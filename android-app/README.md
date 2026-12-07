# ZINGO — تطبيق أندرويد مستقل

تطبيق كامل مبني بـ Capacitor، واجهته محمّلة **داخل الحزمة** (لا يفتح رابط خارجي)، ويتصل بنفس
الـ Cloudflare Worker وقاعدة D1 نفسها اللي يستخدمها الميني آب. لا يلمس البوت ولا الميني آب:
كل كوده بهذا المجلد فقط.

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
  capacitor.config.json     إعداد Capacitor: webDir=www، بدون server.url (حزمة محلية)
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
