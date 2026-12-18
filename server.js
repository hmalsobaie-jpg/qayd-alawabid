'use strict';
// قيد الأوابد الرقمية — خادم المنصة: واجهة برمجية للمواد، دخول المالك، ورفع وتشغيل الملفات الصوتية.
const express = require('express');
const { Pool } = require('pg');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { Transform } = require('stream');
const Busboy = require('busboy');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const MAX_UPLOAD = (parseInt(process.env.MAX_UPLOAD_MB, 10) || 300) * 1024 * 1024;
const SESSION_DAYS = 30;
const SETUP_CODE = process.env.SETUP_CODE || '';
const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
// كلمة مرور المالك تُحفظ مجزّأة في قاعدة البيانات؛ يضبطها المالك من الموقع نفسه برمز تعيين لمرة واحدة.
const auth = { hash: '', stamp: '0', setupUsed: '' };

if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required'); process.exit(1); }
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
// انقطاع اتصال خامل بقاعدة البيانات (عند نوم Neon) لا يجوز أن يُسقط الخادم.
pool.on('error', (e) => console.error('pg idle client error:', e.message));

/* ---------- التخزين: Neon Object Storage (S3) أو القرص المحلي للتجربة ---------- */
const BUCKET = process.env.STORAGE_BUCKET || '';
let storage;
if (process.env.AWS_ENDPOINT_URL_S3 && BUCKET) {
  const { S3Client, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  const { Upload } = require('@aws-sdk/lib-storage');
  const s3 = new S3Client({
    region: process.env.AWS_REGION,
    endpoint: process.env.AWS_ENDPOINT_URL_S3,
    credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });
  storage = {
    kind: 's3',
    put: (key, stream, type) => new Upload({ client: s3, params: { Bucket: BUCKET, Key: key, Body: stream, ContentType: type } }).done(),
    del: (key) => s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key })),
    async get(key, range) {
      const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key, Range: range || undefined }));
      return { stream: r.Body, length: r.ContentLength, contentRange: r.ContentRange };
    },
  };
} else {
  const DIR = path.resolve(process.env.STORAGE_DIR || path.join(__dirname, 'data', 'uploads'));
  const file = (key) => { const p = path.resolve(DIR, key); if (!p.startsWith(DIR + path.sep)) throw new Error('bad key'); return p; };
  storage = {
    kind: 'disk',
    async put(key, stream) {
      const p = file(key); await fs.promises.mkdir(path.dirname(p), { recursive: true });
      await new Promise((ok, no) => { const w = fs.createWriteStream(p); stream.on('error', no); w.on('error', no); w.on('finish', ok); stream.pipe(w); });
    },
    del: (key) => fs.promises.rm(file(key), { force: true }),
    async get(key, range) {
      const p = file(key); const { size } = await fs.promises.stat(p);
      const m = /^bytes=(\d*)-(\d*)$/.exec(range || '');
      if (!m || (m[1] === '' && m[2] === '')) return { stream: fs.createReadStream(p), length: size };
      let start = m[1] === '' ? Math.max(size - Number(m[2]), 0) : Number(m[1]);
      let end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
      if (start >= size || start > end) { const e = new Error('range'); e.name = 'InvalidRange'; e.size = size; throw e; }
      return { stream: fs.createReadStream(p, { start, end }), length: end - start + 1, contentRange: `bytes ${start}-${end}/${size}` };
    },
  };
}

/* ---------- قاعدة البيانات ---------- */
const TYPES = ['fasih', 'nabati', 'media', 'article', 'note'];
async function initDb() {
  await pool.query(`CREATE TABLE IF NOT EXISTS items (
    id uuid PRIMARY KEY, type text NOT NULL, kind text NOT NULL DEFAULT '', title text NOT NULL,
    author text NOT NULL DEFAULT '', url text NOT NULL DEFAULT '', body text NOT NULL DEFAULT '',
    tags text[] NOT NULL DEFAULT '{}', fav boolean NOT NULL DEFAULT false, is_private boolean NOT NULL DEFAULT false,
    audio_key text, audio_name text, audio_type text, audio_size bigint,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text NOT NULL)`);
  await pool.query(`INSERT INTO settings(key,value) VALUES('mode','private') ON CONFLICT DO NOTHING`);
  const seeded = await pool.query(`INSERT INTO settings(key,value) VALUES('seeded','1') ON CONFLICT DO NOTHING RETURNING key`);
  await loadAuth();
  if (seeded.rowCount) {
    const seeds = [
      ['note', 'طريقة التقييد (مثال يمكن حذفه)', '', 'القصائد: اكتب كل بيت في سطر، وافصل بين الشطرين بعلامة النجمة * ليظهر البيت على شطرين.\nالصوتيات والمرئيات: الصق رابط يوتيوب ليعمل المشغل داخل المنصة، أو ارفع ملفاً صوتياً من جهازك.\nالمقالات: الصق الرابط واكتب ملخصاً أو مقتطفاً يذكّرك بسبب حفظه.\nالوسوم تجمع المتشابه عبر الأقسام، والنجمة تميّز المفضلة، وخيار «مادة خاصة» يحجب المادة عن الزوار.', ['مثال'], false],
      ['fasih', 'فتح عمورية', 'أبو تمام', 'السيفُ أصدقُ أنباءً من الكتبِ * في حدِّه الحدُّ بين الجدِّ واللعبِ\nبيضُ الصفائحِ لا سودُ الصحائفِ في * متونهنَّ جلاءُ الشكِّ والريبِ', ['مثال', 'حماسة'], false],
      ['fasih', 'على قدر أهل العزم', 'أبو الطيب المتنبي', 'على قدرِ أهلِ العزمِ تأتي العزائمُ * وتأتي على قدرِ الكرامِ المكارمُ\nوتعظمُ في عينِ الصغيرِ صغارُها * وتصغرُ في عينِ العظيمِ العظائمُ', ['مثال', 'حكمة'], true],
    ];
    let n = 0;
    for (const [type, title, author, body, tags, fav] of seeds)
      await pool.query(`INSERT INTO items(id,type,title,author,body,tags,fav,created_at) VALUES($1,$2,$3,$4,$5,$6,$7, now() + ($8 || ' seconds')::interval)`,
        [crypto.randomUUID(), type, title, author, body, tags, fav, String(n++)]);
  }
}
const toItem = (r) => ({
  id: r.id, type: r.type, kind: r.kind, title: r.title, author: r.author, url: r.url, body: r.body, tags: r.tags,
  fav: r.fav, isPrivate: r.is_private,
  audio: r.audio_key ? { name: r.audio_name, type: r.audio_type, size: Number(r.audio_size) } : null,
  createdAt: new Date(r.created_at).getTime(), updatedAt: new Date(r.updated_at).getTime(),
});
async function loadAuth() {
  const r = await pool.query(`SELECT key,value FROM settings WHERE key IN ('pw_hash','pw_stamp','setup_used')`);
  for (const { key, value } of r.rows) { if (key === 'pw_hash') auth.hash = value; if (key === 'pw_stamp') auth.stamp = value; if (key === 'setup_used') auth.setupUsed = value; }
}
const setSetting = (k, v) => pool.query(`INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2`, [k, v]);
function hashPw(pw) { const salt = crypto.randomBytes(16); return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`; }
function checkPw(pw) {
  if (auth.hash) { const [, salt, h] = auth.hash.split('$'); const a = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 64), b = Buffer.from(h, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); }
  if (ADMIN_PASSWORD) return crypto.timingSafeEqual(Buffer.from(sha(pw)), Buffer.from(sha(ADMIN_PASSWORD)));
  return false;
}
const canLogin = () => !!(auth.hash || ADMIN_PASSWORD);
const canSetup = () => !!SETUP_CODE && sha(SETUP_CODE) !== auth.setupUsed;
function weakPw(pw) {
  pw = String(pw ?? '');
  if (pw.length < 4) return 'كلمة المرور قصيرة. اجعلها أربعة أحرف أو أرقام على الأقل.';
  if (pw.length > 200) return 'كلمة المرور أطول من المسموح.';
  return '';
}
async function savePw(pw) { auth.hash = hashPw(pw); auth.stamp = String(Date.now()); await setSetting('pw_hash', auth.hash); await setSetting('pw_stamp', auth.stamp); }
const getMode = async () => (await pool.query(`SELECT value FROM settings WHERE key='mode'`)).rows[0]?.value === 'public' ? 'public' : 'private';
const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s || '');

/* ---------- الجلسة ---------- */
const sign = (v) => crypto.createHmac('sha256', SESSION_SECRET).update(v).digest('base64url');
function isOwner(req) {
  const m = /(?:^|;\s*)qs=([^;]+)/.exec(req.headers.cookie || ''); if (!m) return false;
  const [exp, sig] = decodeURIComponent(m[1]).split('.'); if (!exp || !sig) return false;
  const good = sign(`${exp}|${auth.stamp}`); if (sig.length !== good.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good)) && Number(exp) > Date.now();
}
const cookie = (req, val, maxAge) => `qs=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${req.secure ? '; Secure' : ''}`;
const attempts = new Map();
function tooMany(ip) {
  const now = Date.now(), a = (attempts.get(ip) || []).filter((t) => now - t < 15 * 60e3);
  a.push(now); attempts.set(ip, a); return a.length > 8;
}

/* ---------- التطبيق ---------- */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: https://i.ytimg.com; media-src 'self' https:; frame-src https://www.youtube-nocookie.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const o = req.headers.origin;
    if (o) { let h = ''; try { h = new URL(o).host; } catch (e) {} if (h !== req.headers.host) return res.status(403).json({ error: 'طلب من مصدر غير مسموح.' }); }
  }
  next();
});
app.use(express.json({ limit: '1mb' }));
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const owner = (req, res, next) => (isOwner(req) ? next() : res.status(401).json({ error: 'هذا الإجراء للمالك فقط. سجّل الدخول أولاً.' }));

app.get('/healthz', (req, res) => res.send('ok'));
app.get('/api/me', wrap(async (req, res) => res.json({ owner: isOwner(req), mode: await getMode(), canLogin: canLogin(), canSetup: canSetup(), maxUploadMb: MAX_UPLOAD / 1048576 })));

app.post('/api/login', (req, res) => {
  if (!canLogin()) return res.status(503).json({ error: 'لم تُعيَّن كلمة مرور المالك بعد.' });
  if (tooMany(req.ip)) return res.status(429).json({ error: 'محاولات كثيرة. انتظر ربع ساعة ثم حاول مجدداً.' });
  if (!checkPw(req.body?.password ?? '')) return res.status(401).json({ error: 'كلمة المرور غير صحيحة.' });
  attempts.delete(req.ip);
  issue(req, res).json({ ok: true });
});
function issue(req, res) {
  const exp = String(Date.now() + SESSION_DAYS * 864e5);
  return res.set('Set-Cookie', cookie(req, encodeURIComponent(`${exp}.${sign(`${exp}|${auth.stamp}`)}`), SESSION_DAYS * 86400));
}
// تعيين كلمة المرور أول مرة أو عند نسيانها: برمز تعيين يُستعمل مرة واحدة ثم يبطل.
app.post('/api/setup', wrap(async (req, res) => {
  if (!canSetup()) return res.status(403).json({ error: 'تعيين كلمة المرور غير متاح الآن. يلزم رمز تعيين جديد.' });
  if (tooMany(req.ip)) return res.status(429).json({ error: 'محاولات كثيرة. انتظر ربع ساعة ثم حاول مجدداً.' });
  const a = Buffer.from(sha(req.body?.code ?? '')), b = Buffer.from(sha(SETUP_CODE));
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'رمز التعيين غير صحيح.' });
  const weak = weakPw(req.body?.password); if (weak) return res.status(400).json({ error: weak });
  await savePw(req.body.password);
  auth.setupUsed = sha(SETUP_CODE); await setSetting('setup_used', auth.setupUsed);
  attempts.delete(req.ip);
  issue(req, res).json({ ok: true });
}));
app.post('/api/password', owner, wrap(async (req, res) => {
  if (tooMany(req.ip)) return res.status(429).json({ error: 'محاولات كثيرة. انتظر ربع ساعة ثم حاول مجدداً.' });
  if (!checkPw(req.body?.current ?? '')) return res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة.' });
  const weak = weakPw(req.body?.password); if (weak) return res.status(400).json({ error: weak });
  await savePw(req.body.password);
  attempts.delete(req.ip);
  issue(req, res).json({ ok: true });
}));
app.post('/api/logout', (req, res) => res.set('Set-Cookie', cookie(req, '', 0)).json({ ok: true }));

app.put('/api/settings', owner, wrap(async (req, res) => {
  const mode = req.body?.mode; if (mode !== 'public' && mode !== 'private') return res.status(400).json({ error: 'وضع غير معروف.' });
  await pool.query(`UPDATE settings SET value=$1 WHERE key='mode'`, [mode]); res.json({ mode });
}));

app.get('/api/items', wrap(async (req, res) => {
  const own = isOwner(req);
  if (!own && (await getMode()) !== 'public') return res.status(401).json({ error: 'المنصة خاصة.' });
  const r = await pool.query(`SELECT * FROM items ${own ? '' : 'WHERE NOT is_private'} ORDER BY created_at DESC`);
  res.set('Cache-Control', 'no-store').json(r.rows.map(toItem));
}));

function clean(b) {
  const s = (v, n) => String(v ?? '').trim().slice(0, n);
  const d = { type: s(b.type, 20), kind: s(b.kind, 40), title: s(b.title, 300), author: s(b.author, 200), url: s(b.url, 2000), body: String(b.body ?? '').trim().slice(0, 200000),
    tags: [...new Set((Array.isArray(b.tags) ? b.tags : []).map((t) => s(t, 60)).filter(Boolean))].slice(0, 30), isPrivate: !!b.isPrivate };
  if (!TYPES.includes(d.type)) return { error: 'قسم غير معروف.' };
  if (!d.title) return { error: 'اكتب عنواناً للمادة.' };
  if (d.url && !/^https:\/\//i.test(d.url)) return { error: 'الرابط يجب أن يبدأ بـ https://' };
  if (d.type !== 'media') d.kind = '';
  return { d };
}
app.post('/api/items', owner, wrap(async (req, res) => {
  const { d, error } = clean(req.body || {}); if (error) return res.status(400).json({ error });
  const r = await pool.query(`INSERT INTO items(id,type,kind,title,author,url,body,tags,is_private) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [crypto.randomUUID(), d.type, d.kind, d.title, d.author, d.url, d.body, d.tags, d.isPrivate]);
  res.status(201).json(toItem(r.rows[0]));
}));
app.put('/api/items/:id', owner, wrap(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'المادة غير موجودة.' });
  const { d, error } = clean(req.body || {}); if (error) return res.status(400).json({ error });
  const r = await pool.query(`UPDATE items SET type=$2,kind=$3,title=$4,author=$5,url=$6,body=$7,tags=$8,is_private=$9,updated_at=now() WHERE id=$1 RETURNING *`,
    [req.params.id, d.type, d.kind, d.title, d.author, d.url, d.body, d.tags, d.isPrivate]);
  if (!r.rowCount) return res.status(404).json({ error: 'المادة غير موجودة.' });
  res.json(toItem(r.rows[0]));
}));
app.patch('/api/items/:id', owner, wrap(async (req, res) => {
  if (!isUuid(req.params.id) || typeof req.body?.fav !== 'boolean') return res.status(400).json({ error: 'طلب غير صالح.' });
  const r = await pool.query(`UPDATE items SET fav=$2 WHERE id=$1 RETURNING *`, [req.params.id, req.body.fav]);
  if (!r.rowCount) return res.status(404).json({ error: 'المادة غير موجودة.' });
  res.json(toItem(r.rows[0]));
}));
app.delete('/api/items/:id', owner, wrap(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'المادة غير موجودة.' });
  const r = await pool.query(`DELETE FROM items WHERE id=$1 RETURNING audio_key`, [req.params.id]);
  if (r.rows[0]?.audio_key) await storage.del(r.rows[0].audio_key).catch((e) => console.error('storage delete failed', e.message));
  res.json({ ok: true });
}));

/* ---------- الملفات الصوتية ---------- */
const AUDIO = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.weba': 'audio/webm',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };
app.post('/api/items/:id/audio', owner, wrap(async (req, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(404).json({ error: 'المادة غير موجودة.' });
  const cur = await pool.query(`SELECT audio_key FROM items WHERE id=$1`, [id]);
  if (!cur.rowCount) return res.status(404).json({ error: 'المادة غير موجودة.' });
  let bb; try { bb = Busboy({ headers: req.headers, defParamCharset: 'utf8', limits: { files: 1, fileSize: MAX_UPLOAD } }); }
  catch (e) { return res.status(400).json({ error: 'صيغة الرفع غير صحيحة.' }); }
  let got = false, done = false;
  const fail = (code, error) => { if (!done) { done = true; res.status(code).json({ error }); } };
  bb.on('file', (field, stream, info) => {
    got = true;
    const name = path.basename(info.filename || 'audio').slice(0, 200), ext = path.extname(name).toLowerCase(), type = AUDIO[ext];
    if (!type) { stream.resume(); return fail(415, 'صيغة الملف غير مدعومة. الصيغ المقبولة: MP3، M4A، AAC، WAV، OGG، FLAC للصوت، وMP4، MOV، WEBM للفيديو.'); }
    const key = `audio/${id}/${crypto.randomUUID()}${ext}`;
    let size = 0, cut = false;
    const counter = new Transform({ transform(c, enc, cb) { size += c.length; cb(null, c); } });
    stream.on('limit', () => { cut = true; });
    stream.pipe(counter);
    storage.put(key, counter, type).then(async () => {
      if (cut) { await storage.del(key).catch(() => {}); return fail(413, `الملف أكبر من الحد المسموح (${MAX_UPLOAD / 1048576} ميغابايت).`); }
      const r = await pool.query(`UPDATE items SET audio_key=$2,audio_name=$3,audio_type=$4,audio_size=$5,updated_at=now() WHERE id=$1 RETURNING *`, [id, key, name, type, size]);
      if (!r.rowCount) { await storage.del(key).catch(() => {}); return fail(404, 'المادة غير موجودة.'); }
      if (cur.rows[0].audio_key) await storage.del(cur.rows[0].audio_key).catch(() => {});
      if (!done) { done = true; res.json(toItem(r.rows[0])); }
    }).catch((e) => { console.error('upload failed', e); fail(502, 'تعذّر حفظ الملف في التخزين. حاول مرة أخرى.'); });
  });
  bb.on('error', () => fail(400, 'انقطع الرفع.'));
  bb.on('close', () => { if (!got) fail(400, 'لم يصل أي ملف.'); });
  req.pipe(bb);
}));
app.delete('/api/items/:id/audio', owner, wrap(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'المادة غير موجودة.' });
  const cur = await pool.query(`SELECT audio_key FROM items WHERE id=$1`, [req.params.id]);
  if (!cur.rowCount) return res.status(404).json({ error: 'المادة غير موجودة.' });
  const r = await pool.query(`UPDATE items SET audio_key=NULL,audio_name=NULL,audio_type=NULL,audio_size=NULL,updated_at=now() WHERE id=$1 RETURNING *`, [req.params.id]);
  if (cur.rows[0].audio_key) await storage.del(cur.rows[0].audio_key).catch((e) => console.error('storage delete failed', e.message));
  res.json(toItem(r.rows[0]));
}));
app.get('/media/:id', wrap(async (req, res) => {
  if (!isUuid(req.params.id)) return res.sendStatus(404);
  const r = await pool.query(`SELECT audio_key,audio_type,is_private FROM items WHERE id=$1`, [req.params.id]);
  const it = r.rows[0];
  if (!it?.audio_key) return res.sendStatus(404);
  if (!isOwner(req) && (it.is_private || (await getMode()) !== 'public')) return res.sendStatus(404);
  let o;
  try { o = await storage.get(it.audio_key, req.headers.range); }
  catch (e) {
    if (e.name === 'InvalidRange') return res.status(416).set('Content-Range', `bytes */${e.size ?? '*'}`).end();
    if (e.name === 'NoSuchKey' || e.code === 'ENOENT') return res.sendStatus(404);
    throw e;
  }
  res.status(o.contentRange ? 206 : 200).set({ 'Content-Type': it.audio_type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' });
  if (o.length != null) res.set('Content-Length', String(o.length));
  if (o.contentRange) res.set('Content-Range', o.contentRange);
  o.stream.on('error', () => res.destroy());
  res.on('close', () => o.stream.destroy?.());
  o.stream.pipe(res);
}));

// ملف الخطوط لا يدخل المستودع: يُقرأ من ملف محلي إن وُجد، وإلا من التخزين الخاص، وإلا يُرسل فارغاً فتعمل الخطوط البديلة.
let fontsCss = null;
app.get('/fonts.css', wrap(async (req, res) => {
  if (fontsCss === null) {
    try {
      const local = path.join(__dirname, 'public', 'fonts.css');
      if (fs.existsSync(local)) fontsCss = await fs.promises.readFile(local, 'utf8');
      else { const o = await storage.get('site/fonts.css'); const parts = []; for await (const c of o.stream) parts.push(c); fontsCss = Buffer.concat(parts).toString('utf8'); }
    } catch (e) { fontsCss = ''; }
  }
  res.type('text/css').set('Cache-Control', 'no-cache').send(fontsCss);
}));
// المالك يرفع ملف الخطوط المضمّنة مرة واحدة من الإعدادات، فيُحفظ في التخزين الخاص.
app.post('/api/site/fonts', owner, express.text({ type: 'text/css', limit: '3mb' }), wrap(async (req, res) => {
  const css = typeof req.body === 'string' ? req.body.trim() : '';
  const rest = css.replace(/@font-face\s*\{[^{}]*\}/g, '').trim();
  if (!css || rest || /url\(\s*(?!data:font\/)/i.test(css) || /@import|expression\(/i.test(css))
    return res.status(400).json({ error: 'الملف غير صالح. المطلوب ملف fonts.css الذي يحوي تعريفات الخطوط المضمّنة فقط.' });
  const { Readable } = require('stream');
  await storage.put('site/fonts.css', Readable.from([Buffer.from(css, 'utf8')]), 'text/css');
  fontsCss = css;
  res.json({ ok: true, faces: (css.match(/@font-face/g) || []).length });
}));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));
app.use((err, req, res, next) => {
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') return res.status(400).json({ error: 'الطلب غير صالح أو أكبر من المسموح.' });
  console.error(err); if (res.headersSent) return res.destroy();
  res.status(500).json({ error: 'حدث خطأ في الخادم. حاول مرة أخرى.' });
});

// الخدمة المجانية تنام بعد ربع ساعة بلا زيارات ولا تستيقظ بثبات، فيزور الخادم عنوانه العام كل عشر دقائق ليبقى مستيقظاً.
const SELF_URL = process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL || '';
if (SELF_URL) setInterval(() => { fetch(SELF_URL.replace(/\/$/, '') + '/healthz').then((r) => { if (!r.ok) console.error('keepalive status', r.status); }).catch((e) => console.error('keepalive failed:', e.message)); }, 10 * 60 * 1000);

initDb().then(() => app.listen(PORT, () => console.log(`listening on ${PORT} · storage=${storage.kind} · login=${canLogin() ? 'on' : 'off'} · setup=${canSetup() ? 'open' : 'closed'} · keepalive=${SELF_URL ? 'on' : 'off'}`)))
  .catch((e) => { console.error('startup failed', e); process.exit(1); });
