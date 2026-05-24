# Solar EMI — mobile app

Capacitor + Vite + React. All state (cfg, slabs) persists on-device via Capacitor
Preferences (Android SharedPreferences in the installed app, localStorage in the
browser during dev).

## Test in the browser (fastest)

```sh
npm run dev
```

Open the URL it prints. Use Chrome DevTools → device toolbar (Ctrl/Cmd+Shift+M)
to see the mobile layout. Edits to admin settings persist across reloads.

## Build the Android APK (command-line only, no Android Studio)

Prereqs (already installed on this Mac):

- Temurin JDK 17 (`brew install --cask temurin@17`)
- Android command-line tools (`brew install --cask android-commandlinetools`)
- SDK components: `platform-tools`, `platforms;android-34`, `build-tools;34.0.0`

Capacitor is pinned to v6 — the last major version that supports JDK 17.
v7/v8 require JDK 21.

To rebuild after changing `src/`:

```sh
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export JAVA_HOME=$(/usr/libexec/java_home -v 17)

cd ~/workspace/nebula/solar-emi-app
npm run build && npx cap sync android
cd android && ./gradlew assembleDebug
```

APK lands at `android/app/build/outputs/apk/debug/app-debug.apk` (~3.8 MB).

## Install on the OnePlus phone

Option A — USB (recommended):

1. On the phone: Settings → About → tap "Build number" 7 times to enable
   Developer Options, then enable **USB debugging**.
2. Plug into the Mac, accept the RSA fingerprint prompt on the phone.
3. From the Android Studio device dropdown pick the phone, click ▶ Run.
   The app installs and launches.

Option B — sideload the APK:

1. Copy `app-debug.apk` to the phone (USB transfer, Google Drive, email).
2. On the phone: open the APK file, allow "Install from unknown source"
   for the file manager / browser when prompted.
3. App appears in the launcher as "Solar EMI".

## When you change pricing logic later

Edit `src/App.tsx`, then:

```sh
npm run build && npx cap sync android
```

Rebuild the APK from Android Studio and reinstall on the phone.

## Where data lives

- App package id: `com.santosh.solaremi`
- On-device storage: Android SharedPreferences (sandboxed to this app, survives
  reboots, removed only when the app is uninstalled)
- No network calls. No cloud.

## Admin password

Currently hardcoded as `solar123` in `App.tsx`. Change there if needed.
