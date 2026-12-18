# قيد الأوابد الرقمية

منصة مختارات شخصية: شعر فصيح ونبطي، صوتيات ومرئيات، مقالات وفوائد.

## التشغيل

```
npm install
DATABASE_URL=postgres://... ADMIN_PASSWORD=... SESSION_SECRET=... npm start
```

## متغيرات البيئة

| المتغير | الغرض |
| --- | --- |
| `DATABASE_URL` | قاعدة بيانات Postgres (مطلوب) |
| `ADMIN_PASSWORD` | كلمة مرور المالك للإضافة والتعديل |
| `SESSION_SECRET` | سر توقيع جلسة الدخول |
| `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `STORAGE_BUCKET` | تخزين الملفات الصوتية (S3). بدونها تُحفظ على القرص المحلي |
| `MAX_UPLOAD_MB` | الحد الأعلى لحجم الملف الصوتي (الافتراضي 150) |

ملفات الخطوط ليست ضمن المستودع.
