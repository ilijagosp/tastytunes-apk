# TastyTunes for Android

TastyTunes for Android controls Cambridge Audio StreamMagic players directly over your home network. This community port was tested on a **Samsung Galaxy S23+ with a Cambridge Audio AXN10**.

The `android` branch contains the source for Android **0.13.12**, tested with the build dated **2026-11-20**. It is based on [TastyTunes desktop 0.12.0](https://github.com/mjoblin/tastytunes/commit/6157e8e2192f95bd277f5cd17b5be60d7f24cb00). See the [desktop README](README.desktop.md) for the original app.

## What you can do

- Discover your player on the local network, or enter its IP address under the sliders icon.
- Browse and manage radio presets, browse USB music attached to the player, and view its playback queue.
- Use Now Playing and the Android media notification for playback controls and artwork. When TIDAL Connect playback is active, TastyTunes can show and control it.
- Tap Play to wake a reachable player from network standby and request playback.

## Install and connect

1. Build the APK below and copy it to your Android phone.
2. Open the APK in your phone's file manager and tap **Install**. If Android asks, allow that file manager to install apps.
3. Open TastyTunes while your phone and streamer are on the same home network. If discovery needs help, tap the sliders icon and enter the player's IP. Allow notifications to use the Android media controls.

## Build the Android APK

Use Node.js 22.12 or newer in the 22.x series, npm, OpenJDK 21 and Android SDK Platform 36 with build tools. Install the SDK components and accept their licenses through Android Studio's SDK Manager or `sdkmanager`. Set `JAVA_HOME` to your JDK directory and `ANDROID_HOME` to your SDK directory. Run these commands from the root of the `android` branch checkout:

```sh
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci
npm run android:sync
(cd android && ./gradlew assembleDebug --no-daemon)
node scripts/archive-android-apk.mjs
```

The debug APK is written to `android/app/build/outputs/apk/debug/` and copied to `android/apk-archive/`. To run the project checks, use `npm run check`.

The Android interface is in `src/mobile/`. Capacitor packages it with the Android project under `android/`, including the native discovery and media notification services.

## Artwork and diagnostics

The phone talks to the streamer over the local network. For missing artwork, TastyTunes can send track or artist information to public artwork services such as Apple iTunes, MusicBrainz, Cover Art Archive, Wikidata, Wikimedia Commons and Radio Paradise.

For Android troubleshooting, open **Settings → Diagnostics** using the sliders icon. You can preview the report and choose **Copy** or **Share diagnostics**. The app retains up to 50 local events, for up to seven days. The report includes connection and playback status while excluding listening names, USB folder names, network names, IP addresses and artwork URLs. Sharing is initiated by you.

## Credits and license

Original TastyTunes desktop project © 2026 [Redacted Cat](https://redactedcat.com/) ([upstream source](https://github.com/mjoblin/tastytunes)). The Android port was developed and tested by [ilijagosp](https://github.com/ilijagosp), October–November 2026.

The source is distributed under **GPL-3.0-only**. See [LICENSE](LICENSE).
