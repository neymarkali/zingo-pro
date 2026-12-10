# ZINGO PRO — Android build

The web app is wrapped with Capacitor. The backend stays on Cloudflare Workers.

## One-time setup (on your machine)
```bash
# 1. Install JDK 17+ and Android Studio (or command-line tools)
#    https://developer.android.com/studio
# 2. In this project:
npm install
npm run android:init      # adds ./android
npm run android:sync     # syncs webDir + plugins
```

## Build APK (no Android Studio)
```bash
npm run android:build     # -> android/app/build/outputs/apk/release/app-release-unsigned.apk
# Sign with your keystore:
jarsigner -verbose -sigalg SHA256withRSA -digestalg SHA-256 \
  -keystore my.keystore android/app/build/outputs/apk/release/app-release-unsigned.apk alias_name
```

## Build AAB (Play Store)
```bash
cd android && ./gradlew bundleRelease
# -> android/app/build/outputs/bundle/release/app-release.aab
```

## Notes
- The app loads the live Worker URL (see capacitor.config.ts `server.url`). Change it to your deployed domain.
- Push notifications require Firebase (FCM) + `@capacitor/push-notifications` (not wired yet — Phase 2).
- The PWA (manifest.json + sw.js) already makes the site installable from the browser (Add to Home Screen) with zero setup.
