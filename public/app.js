'use strict';
const TYPES = {
  fasih: { tab: 'الشعر الفصيح', one: 'قصيدة فصيحة', who: 'الشاعر', poem: true },
  nabati: { tab: 'الشعر النبطي', one: 'قصيدة نبطية', who: 'الشاعر', poem: true },
  media: { tab: 'صوتيات ومرئيات', one: 'مادة صوتية أو مرئية', who: 'المنشد أو المقدّم' },
  article: { tab: 'مقالات', one: 'مقال', who: 'الكاتب أو المصدر' },
  note: { tab: 'فوائد ومتفرقات', one: 'فائدة', who: 'القائل أو المصدر' },
};
const VIEWS = { all: 'all', fasih: 'fasih', nabati: 'nabati', media: 'media', articles: 'article', notes: 'note' };
const HASH = { all: 'all', fasih: 'fasih', nabati: 'nabati', media: 'media', article: 'articles', note: 'notes' };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let me = { owner: false, mode: 'private', canLogin: false, maxUploadMb: 300 };
let items = [], loaded = false, view = 'all', q = '', favOnly = false, tag = '', editingId = null, readingId = null, featId = null;

/* ---------- الاتصال بالخادم ---------- */
async function api(method, url, body) {
  const r = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'تعذّر الاتصال بالخادم. حاول مرة أخرى.'), { status: r.status });
  return j;
}
function uploadAudio(id, file, onProgress) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest(), fd = new FormData(); fd.append('file', file, file.name);
    x.open('POST', `/api/items/${id}/audio`);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch (e) {} x.status < 300 ? ok(j) : no(new Error(j.error || 'تعذّر رفع الملف.')); };
    x.onerror = () => no(new Error('انقطع الاتصال أثناء الرفع. حاول مرة أخرى.'));
    x.send(fd);
  });
}

/* ---------- أدوات ---------- */
const safeUrl = (u) => { u = String(u || '').trim(); return /^https:\/\//i.test(u) ? u : ''; };
function host(u) { try { const h = new URL(u).hostname.replace(/^www\./, ''); return /youtu\.?be/.test(h) ? 'يوتيوب' : /soundcloud/.test(h) ? 'ساوندكلاود' : h; } catch (e) { return ''; } }
function yt(u) {
  try {
    const x = new URL(u), h = x.hostname.replace(/^(www|m|music)\./, '');
    let id = '';
    if (h === 'youtu.be') id = x.pathname.slice(1).split('/')[0];
    else if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
      const m = /^\/(?:shorts|live|embed|v)\/([^/?]+)/.exec(x.pathname);
      id = m ? m[1] : x.searchParams.get('v') || '';
      const list = x.searchParams.get('list');
      if (!id && list && /^[\w-]{10,64}$/.test(list)) return { embed: `https://www.youtube-nocookie.com/embed/videoseries?list=${list}&autoplay=1`, thumb: '' };
    } else return null;
    if (!/^[\w-]{11}$/.test(id)) return null;
    const t = parseInt(x.searchParams.get('t') || x.searchParams.get('start') || '', 10);
    return { embed: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0${t > 0 ? '&start=' + t : ''}`, thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` };
  } catch (e) { return null; }
}
const isAudioUrl = (u) => { try { return /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i.test(new URL(u).pathname); } catch (e) { return false; } };
function playerHtml(i) {
  const u = safeUrl(i.url); let out = '';
  if (i.audio) out += /^video\//.test(i.audio.type)
    ? `<div class="player"><video controls playsinline preload="metadata" src="/media/${esc(i.id)}?v=${i.updatedAt}#t=0.001"></video></div>`
    : `<div class="player"><audio controls preload="none" src="/media/${esc(i.id)}?v=${i.updatedAt}"></audio></div>`;
  const y = u && yt(u);
  if (y) out += `<div class="player"><button type="button" class="yt" data-act="yt" data-embed="${esc(y.embed)}" aria-label="تشغيل المقطع">${y.thumb ? `<img loading="lazy" alt="" src="${esc(y.thumb)}">` : ''}<span class="play">▶</span></button></div>`;
  else if (u && isAudioUrl(u) && !i.audio) out += `<div class="player"><audio controls preload="none" src="${esc(u)}"></audio></div>`;
  return out;
}
function playYt(btn) {
  const f = document.createElement('iframe');
  f.className = 'ytframe'; f.src = btn.dataset.embed; f.title = 'مشغل يوتيوب';
  f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'; f.allowFullscreen = true; f.referrerPolicy = 'strict-origin-when-cross-origin';
  btn.replaceWith(f);
}
const SEP = /\s*(?:\*+|…|\.{3,}|\t+| {3,})\s*/;
function poemHtml(text, max) {
  const lines = String(text || '').replace(/\r/g, '').split('\n'); let out = '', n = 0;
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) { if (out && !out.endsWith('<div class="gap"></div>')) out += '<div class="gap"></div>'; continue; }
    if (max && n >= max) break; n++;
    const p = (l.includes('*') ? l.split(/\s*\*+\s*/) : l.split(SEP)).filter(Boolean);
    out += p.length >= 2 ? `<div class="verse"><span>${esc(p[0])}</span><span>${esc(p.slice(1).join(' '))}</span></div>` : `<div class="verse single">${esc(l)}</div>`;
  }
  return out;
}
const verseCount = (t) => String(t || '').split('\n').filter((l) => l.trim()).length;
const norm = (s) => String(s || '').replace(/[\u064B-\u0652\u0670\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase();
const size = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' م.ب' : Math.max(1, Math.round(b / 1024)) + ' ك.ب');

/* ---------- العرض ---------- */
function filtered() {
  const nq = norm(q.trim());
  return items.filter((i) => (view === 'all' || i.type === view) && (!favOnly || i.fav) && (!tag || (i.tags || []).includes(tag)) &&
    (!nq || norm([i.title, i.author, i.body, i.kind, (i.tags || []).join(' ')].join(' ')).includes(nq)))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}
function renderTabs() {
  const c = { all: items.length }; for (const i of items) c[i.type] = (c[i.type] || 0) + 1;
  $('tabs').innerHTML = [['all', 'الكل'], ...Object.entries(TYPES).map(([k, v]) => [k, v.tab])]
    .map(([k, l]) => `<a href="#${HASH[k]}" ${view === k ? 'aria-current="page"' : ''}>${l}<small>${c[k] || 0}</small></a>`).join('');
}
function renderTags() {
  const m = new Map();
  for (const i of items) if (view === 'all' || i.type === view) for (const t of i.tags || []) m.set(t, (m.get(t) || 0) + 1);
  if (tag && !m.has(tag)) tag = '';
  $('tagrow').innerHTML = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24)
    .map(([t]) => `<button type="button" class="chip" data-tag="${esc(t)}" aria-pressed="${t === tag}">${esc(t)}</button>`).join('');
}
function metaHtml(i, withTags) {
  const T = TYPES[i.type] || TYPES.note, u = safeUrl(i.url);
  return `<span class="chip">${esc(i.type === 'media' && i.kind ? i.kind : T.one)}</span>${i.isPrivate ? '<span class="chip lock">خاصة</span>' : ''}${i.author ? `<span>${esc(i.author)}</span>` : ''}${u ? `<span>${esc(host(u))}</span>` : ''}${withTags ? (i.tags || []).map((t) => `<span class="chip">${esc(t)}</span>`).join('') : ''}`;
}
function cardHtml(i) {
  const T = TYPES[i.type] || TYPES.note, u = safeUrl(i.url);
  let body = '';
  if (T.poem) { const n = verseCount(i.body); body = `<div class="poem">${poemHtml(i.body, 3)}</div>` + (n > 3 ? `<div class="more">${n} أبيات، افتح القصيدة لقراءتها كاملة</div>` : ''); }
  else if (i.body) { const t = i.body.length > 260 ? i.body.slice(0, 260) + '…' : i.body; body = `<p class="excerpt">${esc(t)}</p>`; }
  return `<article class="card ${T.poem ? 'poemcard' : ''}" data-id="${esc(i.id)}">
    <div class="head"><div><h2><button type="button" data-act="read">${esc(i.title || 'بلا عنوان')}</button></h2>
      <div class="meta">${metaHtml(i)}</div></div>
      <button type="button" class="star" data-act="fav" aria-pressed="${!!i.fav}" aria-label="مفضلة" title="مفضلة">★</button></div>
    ${playerHtml(i)}${body}
    <div class="foot">${u ? `<a class="open" href="${esc(u)}" target="_blank" rel="noopener">${i.type === 'article' ? 'قراءة المقال' : 'فتح الرابط'} ↗</a>` : ''}
      ${(i.tags || []).map((t) => `<button type="button" class="chip" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}</div>
  </article>`;
}
function renderList() {
  if (!loaded) return; const L = filtered();
  if (!L.length) {
    const filt = q || favOnly || tag;
    $('list').innerHTML = `<div class="empty">${filt ? 'لا توجد مواد تطابق البحث أو التصفية الحالية.' : !me.owner ? 'لا توجد مواد منشورة في هذا القسم بعد.' : view === 'all' ? 'لم تُضف شيئاً بعد. اضغط «إضافة مادة» لتبدأ.' : 'هذا القسم فارغ. اضغط «إضافة مادة» واختر «' + esc(TYPES[view].one) + '».'}</div>`;
    return;
  }
  $('list').innerHTML = L.map(cardHtml).join('');
}
function renderFeature(pick) {
  const poems = items.filter((i) => TYPES[i.type]?.poem && verseCount(i.body));
  if (!poems.length) { $('feature').hidden = true; return; }
  let it = poems.find((p) => p.id === featId);
  if (!it || pick) { const pool = poems.length > 1 ? poems.filter((p) => p.id !== featId) : poems; it = pool[Math.floor(Math.random() * pool.length)]; featId = it.id; }
  const lines = it.body.split('\n').filter((l) => l.trim()); const s = pick ? Math.floor(Math.random() * lines.length) : 0;
  $('featurePoem').innerHTML = poemHtml(lines.slice(s, s + 1).join('\n'));
  $('featureBy').textContent = [it.author, it.title].filter(Boolean).join(' · ');
  $('shuffle').hidden = !(lines.length > 1 || poems.length > 1);
  $('feature').hidden = false;
}
function render() { renderTabs(); renderTags(); renderList(); renderFeature(false); }
function renderRole() {
  document.body.classList.toggle('is-owner', me.owner);
  $('modeNote').textContent = me.owner ? (me.mode === 'public' ? 'المنصة الآن عامة للزوار.' : 'المنصة الآن خاصة بك.') : '';
}
function route() { const h = location.hash.replace('#', ''); view = VIEWS[h] || 'all'; tag = ''; if (loaded) render(); }
addEventListener('hashchange', route);

/* ---------- التحميل والدخول ---------- */
async function boot() {
  $('gate').hidden = false; $('app').hidden = true; $('gateBox').textContent = 'جارٍ التحميل…';
  try { me = await api('GET', '/api/me'); }
  catch (e) { $('gateBox').textContent = 'تعذّر الاتصال بالمنصة. أعد تحميل الصفحة بعد قليل.'; return; }
  renderRole();
  if (!me.owner && me.mode !== 'public') {
    $('gateBox').innerHTML = 'هذه المنصة خاصة بصاحبها.<br><button class="btn primary" type="button" id="gateLogin">دخول المالك</button>';
    $('gateLogin').onclick = openLogin; return;
  }
  try { items = await api('GET', '/api/items'); }
  catch (e) { $('gateBox').textContent = e.message; return; }
  loaded = true; $('gate').hidden = true; $('app').hidden = false;
  const h = location.hash.replace('#', ''); view = VIEWS[h] || 'all'; render();
}
function openLogin() {
  if (!me.canLogin && me.canSetup) return openPw('setup');
  $('pw').value = ''; $('loginErr').textContent = me.canLogin ? '' : 'لم تُعيَّن كلمة مرور المالك بعد، ويلزم رمز تعيين جديد.';
  $('setupLink').hidden = !me.canSetup; $('login').showModal(); $('pw').focus();
}
let pwMode = 'setup';
function openPw(mode) {
  pwMode = mode; for (const d of ['login', 'settings']) if ($(d).open) $(d).close();
  $('pwTitle').textContent = mode === 'setup' ? 'تعيين كلمة مرور المالك' : 'تغيير كلمة المرور';
  $('pwCodeWrap').hidden = mode !== 'setup'; $('pwCurWrap').hidden = mode !== 'change';
  for (const f of ['pwCode', 'pwCur', 'pwNew', 'pwNew2']) $(f).value = '';
  $('pwErr').textContent = ''; $('pwDialog').showModal(); $(mode === 'setup' ? 'pwCode' : 'pwCur').focus();
}
$('setupLink').onclick = () => openPw('setup');
$('changePwBtn').onclick = () => openPw('change');
$('pwCancel').onclick = () => $('pwDialog').close();
$('pwForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('pwNew').value !== $('pwNew2').value) { $('pwErr').textContent = 'الكلمتان غير متطابقتين.'; $('pwNew2').focus(); return; }
  $('pwSave').disabled = true; $('pwErr').textContent = '';
  try {
    if (pwMode === 'setup') await api('POST', '/api/setup', { code: $('pwCode').value.trim(), password: $('pwNew').value });
    else await api('POST', '/api/password', { current: $('pwCur').value, password: $('pwNew').value });
    for (const f of ['pwCode', 'pwCur', 'pwNew', 'pwNew2']) $(f).value = '';
    $('pwDialog').close(); loaded = false; await boot();
  } catch (err) { $('pwErr').textContent = err.message; }
  $('pwSave').disabled = false;
});
$('loginLink').onclick = openLogin;
$('loginCancel').onclick = () => $('login').close();
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault(); $('loginBtn').disabled = true; $('loginErr').textContent = '';
  try { await api('POST', '/api/login', { password: $('pw').value }); $('pw').value = ''; $('login').close(); loaded = false; await boot(); }
  catch (err) { $('loginErr').textContent = err.message; }
  $('loginBtn').disabled = false;
});
$('logoutBtn').onclick = async () => { try { await api('POST', '/api/logout'); } catch (e) {} loaded = false; items = []; boot(); };

$('settingsBtn').onclick = () => { $(me.mode === 'public' ? 'modePublic' : 'modePrivate').checked = true; $('setErr').textContent = ''; $('settings').showModal(); };
$('setCancel').onclick = () => $('settings').close();
$('fontsFile').addEventListener('change', async () => {
  const f = $('fontsFile').files[0]; if (!f) return;
  $('fontsHint').textContent = 'جارٍ رفع الخطوط…';
  try {
    const r = await fetch('/api/site/fonts', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'text/css' }, body: await f.text() });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'تعذّر رفع الخطوط.');
    $('fontsHint').textContent = `تم حفظ ${d.faces} خطوط. أعد تحميل الصفحة لتظهر.`;
  } catch (err) { $('fontsHint').textContent = err.message; }
  $('fontsFile').value = '';
});
$('setForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { const r = await api('PUT', '/api/settings', { mode: $('modePublic').checked ? 'public' : 'private' }); me.mode = r.mode; renderRole(); $('settings').close(); }
  catch (err) { $('setErr').textContent = err.message; }
});

/* ---------- المحرر ---------- */
function syncForm() {
  const t = $('fType').value, T = TYPES[t];
  $('kindWrap').hidden = t !== 'media';
  $('lAuthor').textContent = T.who;
  $('lUrl').textContent = t === 'media' || t === 'article' ? 'الرابط' : 'الرابط (اختياري)';
  $('lBody').textContent = T.poem ? 'نص القصيدة' : t === 'media' ? 'ملاحظاتك عن المادة' : t === 'article' ? 'ملخص أو مقتطف وملاحظاتك' : 'النص';
  $('hBody').hidden = !T.poem;
  $('fBody').classList.toggle('versebox', !!T.poem);
}
function openEditor(id) {
  editingId = id || null; const i = items.find((x) => x.id === id);
  $('editorTitle').textContent = i ? 'تعديل المادة' : 'إضافة مادة';
  $('fType').value = i ? i.type : view !== 'all' ? view : 'fasih';
  $('fKind').value = i?.kind || 'نشيد'; $('fTitle').value = i?.title || ''; $('fAuthor').value = i?.author || '';
  $('fUrl').value = i?.url || ''; $('fBody').value = i?.body || ''; $('fTags').value = (i?.tags || []).join('، ');
  $('fPrivate').checked = !!i?.isPrivate; $('fAudio').value = ''; $('fRemoveAudio').checked = false;
  $('rmWrap').hidden = !i?.audio;
  $('hAudio').textContent = i?.audio ? `الملف الحالي: ${i.audio.name} (${size(i.audio.size)}). اختيار ملف جديد يستبدله.` : `حتى ${me.maxUploadMb} ميغابايت. صوت: MP3، M4A، WAV، OGG. فيديو: MP4، MOV، WEBM.`;
  $('fErr').textContent = ''; $('saveBtn').disabled = false; $('saveBtn').textContent = 'حفظ';
  syncForm(); $('editor').showModal(); $('fTitle').focus();
}
$('fType').addEventListener('change', syncForm);
$('addBtn').onclick = () => openEditor();
$('cancelBtn').onclick = () => $('editor').close();
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const type = $('fType').value, title = $('fTitle').value.trim(), url = $('fUrl').value.trim(), body = $('fBody').value.trim();
  const file = $('fAudio').files[0], old = items.find((x) => x.id === editingId);
  const hasAudio = !!file || (!!old?.audio && !$('fRemoveAudio').checked);
  const bad = (msg, el) => { $('fErr').textContent = msg; el.focus(); };
  if (!title) return bad('اكتب عنواناً للمادة.', $('fTitle'));
  if (url && !safeUrl(url)) return bad('الرابط يجب أن يبدأ بـ https://', $('fUrl'));
  if (TYPES[type].poem && !body) return bad('أضف نص القصيدة.', $('fBody'));
  if (type === 'media' && !url && !hasAudio && !body) return bad('أضف رابطاً أو ملفاً صوتياً أو مرئياً.', $('fUrl'));
  if (type === 'article' && !url && !body) return bad('أضف الرابط أو ملخصاً للمقال.', $('fUrl'));
  if (file && file.size > me.maxUploadMb * 1048576) return bad(`الملف أكبر من الحد المسموح (${me.maxUploadMb} ميغابايت).`, $('fAudio'));
  const data = { type, kind: type === 'media' ? $('fKind').value : '', title, author: $('fAuthor').value.trim(), url, body,
    tags: [...new Set($('fTags').value.split(/[،,]/).map((s) => s.trim()).filter(Boolean))], isPrivate: $('fPrivate').checked };
  $('saveBtn').disabled = true; $('fErr').textContent = '';
  let saved = null;
  try {
    saved = old ? await api('PUT', '/api/items/' + old.id, data) : await api('POST', '/api/items', data);
    editingId = saved.id; put(saved);
    if (old?.audio && $('fRemoveAudio').checked && !file) { saved = await api('DELETE', `/api/items/${saved.id}/audio`); put(saved); }
    if (file) { saved = await uploadAudio(saved.id, file, (p) => { $('saveBtn').textContent = `جارٍ رفع الملف ${p}%`; }); put(saved); }
    $('editor').close(); render();
    if (readingId === saved.id) openReader(saved.id);
  } catch (err) {
    $('fErr').textContent = (saved ? 'حُفظت المادة، لكن: ' : '') + err.message; if (saved) render();
  }
  $('saveBtn').disabled = false; $('saveBtn').textContent = 'حفظ';
});
function put(it) { items = items.filter((x) => x.id !== it.id).concat(it); }

/* ---------- القارئ ---------- */
function openReader(id) {
  const i = items.find((x) => x.id === id); if (!i) return; readingId = id; const T = TYPES[i.type] || TYPES.note, u = safeUrl(i.url);
  $('rTitle').textContent = i.title || 'بلا عنوان'; $('rTitle').className = T.poem ? '' : 'plain';
  $('rMeta').innerHTML = metaHtml(i, true);
  $('rPlayer').innerHTML = playerHtml(i);
  $('rBody').innerHTML = T.poem ? `<div class="poem">${poemHtml(i.body)}</div>` : i.body ? `<div class="prose">${esc(i.body)}</div>` : '';
  $('rLink').innerHTML = u ? `<p><a class="open" href="${esc(u)}" target="_blank" rel="noopener">فتح الرابط في ${esc(host(u))} ↗</a></p>` : '';
  $('rCopy').textContent = 'نسخ النص'; $('rCopy').hidden = !i.body; resetDel();
  if (!$('reader').open) $('reader').showModal();
}
function resetDel() { $('rDel').textContent = 'حذف'; $('rDel').dataset.arm = ''; }
$('rClose').onclick = () => $('reader').close();
$('reader').addEventListener('close', () => { readingId = null; $('rPlayer').innerHTML = ''; });
$('rPlayer').addEventListener('click', (e) => { const b = e.target.closest('[data-act="yt"]'); if (b) playYt(b); });
$('rEdit').onclick = () => { const id = readingId; $('reader').close(); openEditor(id); };
$('rCopy').onclick = async () => {
  const i = items.find((x) => x.id === readingId); if (!i) return;
  const txt = [i.title, i.author, '', i.body].filter((v, k) => k === 2 || v).join('\n');
  try { await navigator.clipboard.writeText(txt); $('rCopy').textContent = 'تم النسخ'; } catch (e) { $('rCopy').textContent = 'تعذّر النسخ'; }
};
$('rDel').onclick = async () => {
  if (!$('rDel').dataset.arm) { $('rDel').dataset.arm = '1'; $('rDel').textContent = 'تأكيد الحذف نهائياً'; return; }
  const id = readingId;
  try { await api('DELETE', '/api/items/' + id); items = items.filter((x) => x.id !== id); $('reader').close(); render(); }
  catch (e) { $('rDel').textContent = 'تعذّر الحذف، حاول مجدداً'; $('rDel').dataset.arm = ''; }
};

/* ---------- القائمة والتصفية ---------- */
$('list').addEventListener('click', async (e) => {
  const tg = e.target.closest('[data-tag]');
  if (tg) { tag = tag === tg.dataset.tag ? '' : tg.dataset.tag; renderTags(); renderList(); return; }
  const b = e.target.closest('[data-act]'); if (!b) return;
  if (b.dataset.act === 'yt') return playYt(b);
  const id = b.closest('.card').dataset.id, i = items.find((x) => x.id === id); if (!i) return;
  if (b.dataset.act === 'read') openReader(id);
  if (b.dataset.act === 'fav' && me.owner) {
    const fav = !i.fav; i.fav = fav; b.setAttribute('aria-pressed', fav);
    try { await api('PATCH', '/api/items/' + id, { fav }); } catch (err) { i.fav = !fav; b.setAttribute('aria-pressed', !fav); }
    if (favOnly) renderList();
  }
});
$('tagrow').addEventListener('click', (e) => { const b = e.target.closest('[data-tag]'); if (!b) return; tag = tag === b.dataset.tag ? '' : b.dataset.tag; renderTags(); renderList(); });
$('q').addEventListener('input', (e) => { q = e.target.value; renderList(); });
$('favOnly').onclick = () => { favOnly = !favOnly; $('favOnly').setAttribute('aria-pressed', favOnly); renderList(); };
$('shuffle').onclick = () => renderFeature(true);
$('featurePoem').onclick = () => featId && openReader(featId);
$('featurePoem').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); featId && openReader(featId); } };

boot();
