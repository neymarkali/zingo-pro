# ZINGO — تطبيق أندرويد مستقل

تطبيق كامل مبني بـ Capacitor، ويتصل بنفس الـ Cloudflare Worker وقاعدة D1 نفسها اللي
يستخدمها الميني آب. لا يلمس البوت ولا الميني آب: كل كوده بهذا المجلد فقط.

## التحديثات — بدون حذف وتنزيل

- **الواجهة حيّة**: عند كل فتح، `assets/boot.js` يجيب آخر واجهة من
  `https://<worker>/app/`. أي تعديل على الشاشات أو النصوص أو الأزرار بيوصل لكل
  الأجهزة المثبّتة بعد نشر الـ Worker، بدون APK جديد.
- **نسخة محلية احتياطية**: إذا ما في إنترنت أو النشر مكسور، بيشتغل الكود المحفوظ
  داخل الحزمة (`www/`) — التطبيق ما يوقف.
- **الحساب محفوظ**: الواجهة تبقى على نفس أصل التطبيق، فالتوكين والاسم ما بينمسحوا.
- **تحديث APK فقط عند الضرورة** (صلاحية جديدة، إضافة أصلية): التطبيق يقارن
  `window.ZINGO_BUILD.code` (من `assets/build.js`) مع `/api/app/version`؛ إذا في
  أحدث بيطلع شريط فيه الحجم الحقيقي وزر تنزيل، والتنصيب بيمشي فوق القديم.

نشر واجهة جديدة:
```bash
npm run app:publish        # ينسخ android-app/www → public/app + version.json
npx wrangler deploy
```
وتسجيل نسخة APK جديدة (بعد رفع الملف):
```
/setapk <رابط APK>
/setapp <رقم النسخة> | <شو تغيّر>
```

## نسخة التطبيق
رقم النسخة الوحيد هو `android-app/app-version.json`:
```json
{ "code": 140, "name": "1.7.0" }
```
- الـworkflow ياخده ويكتبه بـ`www/assets/build.js` و`versionCode`/`versionName` في Gradle.
  فما في رقمين مختلفين.
- نفس الرقم لازم ينحفظ عند اللاعبين عبر `/setapp <code>`، والرابط عبر `/setapk`.
- كل بناء بينشر Release على GitHub بوسم `apk-<code>` — رابط تنزيل عريض بدون تسجيل دخول:
  `https://github.com/neymarkali/zingo-pro/releases/download/apk-<code>/app-debug.apk`

## ما يشاركه مع الميني آب
| العنصر | المصدر |
| --- | --- |
| الـ API والمنطق (نقاط، ترتيب، جوائز، أبطال) | `../worker.js` نفسه — بدون نسخة ثانية |
| قاعدة البيانات | نفس D1 (`zingo-pro-db`) عبر الـ Worker |
| الحساب | مستقل: `POST /api/auth/device` يصدر توكين `X-Session-Token` موقّع، أو دخول برقم الهاتف |

### الدخول برقم الهاتف (الكود على تلغرام)

1. اللاعب يضغط «📱 مشاركة رقمي» داخل البوت (`/start` أو `/phone`) — هذا الحفظ الوحيد لرقمه،
   ويُخزَّن كآخر ٩ أرقام في جدول `z_contacts`.
2. في التطبيق: يكتب رقمه → `POST /api/auth/phone/start` يولّد كود ٦ أرقام ويبعته على نفس
   محادثة تلغرام (صلاحية ١٠ دقايق، ٥ محاولات، ٢٠ ثانية بين كل إرسال). بدون SMS.
3. `POST /api/auth/phone/check` يتحقق من الكود ويعطي جلسة لحساب تلغرام نفسه (`id` رقمي)،
   فتصير نفس النقاط والاسم والإنجازات تبع الميني آب. رمز الكود يُخزَّن HMAC، مش نص صريح.


الحساب في التطبيق معرّفه `web:<uuid>`، وحساب تلغرام معرّفه رقمي — الحسابين منفصلين
وكل واحد بياناته لحاله، وما في أي جدول جديد مطلوب لهذا الفصل.

## البنية
```
android-app/
  capacitor.config.json     إعداد Capacitor: webDir=www، بدون server.url (الواجهة تُجلب من /app)
  package.json              @capacitor/core|cli|android + local-notifications
  www/
    index.html              الهيكل: هيدر، تبويبات، شيت التسجيل
    assets/style.css        ثيم داكن/ذهبي، RTL، safe-area
    assets/api.js           جلسة الجهاز + كاش JSON محلي + خريطة أخطاء عربية
    assets/app.js           الشاشات: المباريات، الترتيب، الأبطال، حسابي
  android/                  مشروع Gradle (مولَّد بـ npx cap add android)
```

## شو موجود فعلياً
- **دخول مستقل**: أول تشغيل يطلب الاسم + الموافقة على الشروط (`POST /api/consent` ثم
  `POST /api/profile`)، والتوكين ينحفظ بالجهاز وبيتجدد وحده إذا انتهى.
- **المباريات**: الجولة الحالية بفئتها (مجاني/PRO/VIP)، وقت القفل، نتائج المباريات،
  توقعات `1 / X / 2` و«الهدفين» و«كومبو» للفئة المجانية، محفوظة فوراً على السيرفر.
- **توقع مجموع الأهداف** للجولة (0–99).
- **الترتيب**: ترتيب الجولة مع تمييز صفّك والإطار الذهبي.
- **سجل الأبطال**: أفضل ٣ لكل جولة معتمدة.
- **كاش بدون إنترنت**: آخر نسخة ناجحة من كل شاشة تنحفظ محلياً وتنعرض مع تنبيه.
- **إشعارات**: عند لقاء جولة جديدة، وشرح عن أي جولة خلصت (وتذكير قبل القفل بنص ساعة)
  عبر `@capacitor/local-notifications`؛ ولو الإضافة مو متوفرة (مثل المتصفح) يظهر تنبيه داخلي.

## البناء (على جهازك — يحتاج JDK 17 + Android SDK)
```bash
cd android-app
npm install
npx cap sync android          # ينسخ www + الإضافات إلى مشروع أندرويد
cd android && ./gradlew assembleDebug     # → app/build/outputs/apk/debug/app-debug.apk
# إصدار متوقّع (قبل الرفع للمتجر):
./gradlew assembleRelease     # يوقّع بمفتاحك (keystore) أو bundleRelease لـ AAB
```
أو من الجذر: `cd android-app && npm run apk`.

## الأيقونة وشاشة البداية
- الأيقونة الرئيسية: `assets/icon-1024.png` (مولّدة)، ومنها تُشتق كل المقاسات:
  `mipmap-{mdpi..xxxhdpi}/ic_launcher.png` + `ic_launcher_round.png` (مقصوصة دائرياً)
  + `ic_launcher_foreground.png` (طبقة الأيقونة التكيفية داخل 66% الآمنة)، والخلفية `#0A1224`.
- شاشة البداية: `drawable*/splash.png` لكل الاتجاهات والكثافات (زوايا/أرضي): شعار Z داخل حلقة
  ذهبية على تدرّج كحلي، بنفس هوية التطبيق.
- شاشة بداية داخل الويب (`#boot` بـ`www/index.html`): تظهر أول ما يفتح التطبيق وتتلاشى مع أول
  رد من الـAPI (وفي مهلة 6 ثوانٍ كحد أقصى).

### إعادة التوليد بعد تغيير الشعار
```bash
node scripts/make-assets.mjs   # يحتاج sharp (مثبّت في مشروع الجذر)
npx cap sync android
```

## إشعارات FCM (Firebase Cloud Messaging)

1. أنشئ مشروعاً في Firebase Console → Add app (Android)، Package name: **`com.zingopro.competition`**.
2. حمّل `google-services.json` وضعه **بالضبط** في:
   `android-app/android/app/google-services.json`
   (الـ build.gradle يكتشفه تلقائياً ويطبّق `com.google.gms.google-services`؛ إذا لم يوجد، البناء ينجح لكن الإشعارات won't work.)
3. في Firebase → Project settings → Cloud Messaging، فعّل **FCM API (V1)** وأنشئ **Service Account** (JSON) — نحتاجه لاحقاً لإرسال الإشعارات من الـ Worker (اختياري، للإرسال من الخادم).
4. Build.gradle:
   - project-level: `classpath 'com.google.gms:google-services:4.5.0'` (موجود)
   - app-level: الـ plugin يُطبَّق تلقائياً عند وجود `google-services.json`
   - التبعية `@capacitor/push-notifications` (أضيفت) تجلب `firebase-messaging`.
5. الأذونات: `POST_NOTIFICATIONS` مضاف في `AndroidManifest.xml` (Android 13+).
6. Token: عند فتح التطبيق/تسجيل الدخول، `PushNotifications.register()` يُنتج توكن، ويُرسل إلى `POST /api/push/register` (معرّف بجلسة الجهاز) ويُحفظ في D1 (`z_push_tokens`).
7. سلوك الاستقبال:
   - تطبيق مغلق/في الخلفية: النظام (FCM) يعرض الإشعار في شريط الإشعارات تلقائياً.
   - تطبيق مفتوح: `pushNotificationReceived` يعرض Toast داخل التطبيق.
   - ضغط الإشعار: `pushNotificationActionPerformed` ينقلك إلى التبويب (matches/ranking/champions/me).

## تشغيل الإشعارات والتطبيق مسكّر (الخطوات المتبقية)

الخادم صار يبعت الإشعارات بنفسه (`pushOut` في `worker.js`): رسالة تلغرام لحساب تلغرام،
ودفع FCM لتطبيق الأندرويد. لتشتغل على الأندرويد لازم هالثلاث خطوات مرة وحدة:

1. **مشروع Firebase**: أنشئه بـ package name `com.zingopro.competition`، ونزّل `google-services.json`.
2. **الملف داخل الـAPK**: ما ينحفظ بالريبو. حفظه كـ secret بالريبو باسم `GOOGLE_SERVICES_JSON`
   (نص base64 للملف: `base64 -w0 google-services.json`). الـworkflow بيكتبه وقت البناء.
3. **مفتاح الإرسال للخادم**: Firebase → Project settings → Service accounts → Generate new private key.
   حفظ الـJSON كامل كـ secret للـWorker باسم `FCM_SA_JSON`:
   `npx wrangler secret put FCM_SA_JSON`

بعدها: بناء APK جديد (push على main يلمس `android-app/**`)، وتنصيبه. أول فتح بيسجّل توكن FCM
بجدول `z_push_tokens`. للتأكد: `POST /api/admin/push-test` (بجلسة الآدمن) ويقول عدد الأجهزة
المسجّلة، ويبعت إشعار لعندك — سكّر التطبيق وشوف إذا وصل.

- أنواع تُبعت برّا التطبيق فقط: تحدي، جائزة، اشتراك، عجلة، ليغ، مباراة مضاعفة، تذكير القفل.
  نتيجة الجولة تبقى على جرس التطبيق لأنها بتوصل لكل اللاعبين دفعة وحدة.
- `TG_PUSH=0` يوقف رسائل تلغرام (اختياري).

### إرسال إشعار تجريبي
من Firebase Console → Cloud Messaging → Send test message، أدخل توكن الجهاز (يظهر في logcat/Android Studio) — يجب أن يصل حتى لو كان التطبيق مغلقاً.

## ما تبقّى (معروف ومو مخفي)
1. **الإشعارات الفورية الحقيقية (FCM)**: الموجود الآن إشعارات محلية + تنبيهات داخل التطبيق.
   الدفع الحقيقي لما يكون التطبيق مسكّر يحتاج مشروع Firebase و`google-services.json`، وبعدها
   `@capacitor/push-notifications` وربط توكن FCM بجدول المستخدمين.
2. **أيقونة/سبلاش مخصصين**: حالياً أيقونة Capacitor الافتراضية؛ لازم PNG بالمقاسات أو
   `@capacitor/assets`.
3. **بناء الـ APK ما صار من بيئة التطوير هون** (ما في Android SDK) — الملفات جاهزة والبناء
   بيتنفّذ على جهازك بالأوامر أعلاه.
