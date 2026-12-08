# Alaa World — عالم آلاء

تطبيق ويب هادئ ومريح لآلاء ورد (Alaa Ward)، بخلفية مجرّة هادئة (أزرق وبنفسجي، من غير أي محتوى رومانسي).
فيه 3 أقسام في شريط سفلي: **الرسائل اليومية**، **الأشعار**، **الصور**.
المحتوى كله بييجي live من Firebase (Firestore) فأي تعديل بيوصل فورًا من غير ما حد يحمّل التطبيق تاني.

## التشغيل

```bash
npm install
npm run dev      # للتجربة على http://localhost:5173
npm run build    # بينتج مجلد dist/ الجاهز للنشر
npm run preview  # لمعاينة نسخة الإنتاج
```

للنشر: ارفع محتويات `dist/` على أي استضافة ثابتة (Firebase Hosting, Netlify, Vercel, GitHub Pages…).
التطبيق PWA — بعد فتحه من المتصفح على الموبايل، اختار **Add to Home Screen / إضافة إلى الشاشة الرئيسية** وهيتثبّت كأيقونة زي أي تطبيق.

## آلاء بتفتح التطبيق إزاي؟

من غير أي تسجيل دخول. بتفتح اللينك على طول وتلاقي رسالة اليوم والأشعار والصور.
الصور تقدر تضيفها هي كمان من زرار «إضافة صورة» — بتتخزن باسم «آلاء».

## زر الإدارة (لأحمد بس)

زر الإدارة **مخفي تمامًا** في أول فتح. عشان يظهر:

1. اضغط على عنوان **Alaa World** اللي فوق **5 مرات بسرعة** (أو اضغط عليه مطولًا ثانيتين).
2. هتظهر شاشة دخول الأدمن.
3. ادخل بالإيميل: `ahmedmohamedabdullah132006@gmail.com` وكلمة السر بتاعتك في Firebase.
4. بعد الدخول الناجح، زر **«⚙️ زر الإدارة»** هيظهر على الجهاز/المتصفح ده بس، وآلاء مش هتشوفه على جهازها.

من لوحة الإدارة تقدر: تضيف/تعدّل/تحذف الأشعار، تعدّل رسالة اليوم، وتضيف صور.
وفيه زرارين: **«إخفاء زر الإدارة من الجهاز ده»** و **«تسجيل الخروج»**.

### ⚠️ خطوة لازم أحمد يعملها قبل أول دخول أدمن

التطبيق **مش** بينشئ حساب أدمن ولا بيختار كلمة سر. لازم أحمد يعمل الحساب بنفسه مرة واحدة:

1. افتح [Firebase Console](https://console.firebase.google.com/project/processing-hub-93f97/authentication/users)
2. Authentication ← Users ← **Add user**
3. Email: `ahmedmohamedabdullah132006@gmail.com` — واختار كلمة سر قوية واحفظها.
4. بعدها ادخل بيها من التطبيق زي ما هو مشروح فوق.

> ملاحظة تقنية: إعداد Firebase في `src/firebase.js` مأخوذ من `google-services.json` بتاع مشروع `processing-hub-93f97`. الـ `appId` الحالي هو بتاع تطبيق الأندرويد؛ لو حابب App ID مخصص للويب، ضيف Web App من Firebase Console ← Project settings ← Your apps، واستبدل `appId` بس. الـ Firestore/Auth/Storage شغالين بنفس إعدادات المشروع.

## الرسائل اليومية — التدوير

- **100 رسالة** مكتوبة في `src/messages.js` (دعاء + تشجيع + تحفيز، من غير محتوى رومانسي).
- **اليوم 1 = 2026-12-08** (رسالة 1)، اليوم 2 = 2026-12-09 (رسالة 2)… وهكذا، وبعد اليوم 100 بترجع من الأول.
- التدوير بيحصل على الساعة **12 بالليل** حسب تاريخ الجهاز.
- لو فيه رسائل في Firestore collection `daily_messages` (وثيقة `day-N` فيها `day` و`text`)، التطبيق بيستخدمها فورًا عن طريق `onSnapshot` — والأدمن يقدر يعدّل رسالة اليوم من التطبيق نفسه. ولو مفيش، بيستخدم الـ 100 المحفوظة في التطبيق.

## Firestore — المجموعات المستخدمة

| Collection | الاستخدام |
|---|---|
| `daily_messages` | وثائق `day-1` … `day-100` — `{ day, text, updatedAt, updatedBy }` (اختياري، للتعديل من الأدمن) |
| `poems` | `{ title, text, createdAt, createdBy }` — الأدمن بس اللي بيضيف/يعدّل/يحذف |
| `photos` | `{ url, storedAs, addedBy, createdAt }` — أحمد وآلاء يقدروا يضيفوا |

كل المجموعات بتتقرأ بـ `onSnapshot`، فأي تغيير في Firebase بيوصل للتطبيق لحظيًا.

### قواعد Firestore المقترحة (حطّها في Console ← Firestore ← Rules)

```js
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /daily_messages/{doc} { allow read: if true; allow write: if request.auth != null && request.auth.token.email == 'ahmedmohamedabdullah132006@gmail.com'; }
    match /poems/{doc}         { allow read: if true; allow write: if request.auth != null && request.auth.token.email == 'ahmedmohamedabdullah132006@gmail.com'; }
    match /photos/{doc}        { allow read: if true; allow create: if true; allow update, delete: if request.auth != null && request.auth.token.email == 'ahmedmohamedabdullah132006@gmail.com'; }
  }
}
```

## الصور — التخزين

- الصور بتترفع لـ **Firebase Storage** تحت `photos/`، وبيتحفظ رابطها في Firestore.
- لو Storage مش مفعّل أو قواعد الرفع بتمنع، التطبيق بيحوّل تلقائيًا لتخزين الصورة كـ data URL داخل Firestore وبيعرض ملاحظة بكده. الحل: فعّل Storage من Firebase Console ← Storage ← Get started، وحط قواعد تسمح بالقراءة والرفع، مثلاً:

```js
rules_version = '2';
service firebase.storage {
  match /b/{bucket}/o {
    match /photos/{file} { allow read: if true; allow write: if true; }
  }
}
```

(لو عايز تضيّقها بعدين، خلّي الكتابة للأدمن بس والقراءة للكل — بس وقتها آلاء مش هتقدر ترفع صور.)

## التقنية

- Vite + JavaScript (Vanilla) + Firebase JS SDK v11 (Firestore, Auth, Storage)
- عربي RTL، موبايل أولًا، خط كبير وواضح
- خلفية مجرّة بـ CSS gradients + نجوم

## النشر على GitHub

المستودع المقترح: `alaa-world-app` تحت حساب `ahmedmohamedabdullah132006-tech`.

> ⚠️ حالة الرفع (8 ديسمبر 2026): الكود جاهز ومتجهّز في git محليًا (commit جاهز على branch `main`)، **لكن الرفع لـ GitHub لم يتم** — محاولة إنشاء المستودع من خلال اتصال GitHub رجّعت `403 Resource not accessible by integration` (التطبيق المتصل معندوش صلاحية إنشاء مستودعات). لازم أحمد يعمل المستودع بنفسه من GitHub، وبعدها الرفع بيتم بالأوامر دي:

```bash
cd alaa-world
# المستودع لازم يكون اتعمل الأول على GitHub من github.com/new باسم alaa-world-app
git remote add origin https://github.com/ahmedmohamedabdullah132006-tech/alaa-world-app.git
git push -u origin main
```

(بديل: `gh repo create alaa-world-app --public --source=. --push` من جهاز فيه `gh` مسجّل دخوله.)
