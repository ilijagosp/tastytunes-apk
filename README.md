# TastyTunes for Android

TastyTunes for Android controls Cambridge Audio StreamMagic players over your home network. One APK supports **Android phones, Android TV, and Google TV**. Version 0.13.32 was tested on a **Samsung Galaxy S23+** and a **Sony Bravia Android TV**.

The `android` branch contains the Android port, based on [TastyTunes desktop 0.12.0](https://github.com/mjoblin/tastytunes/commit/6157e8e2192f95bd277f5cd17b5be60d7f24cb00). See the [desktop README](README.desktop.md) for the original app.

## Install and connect

**[Download the 0.13.32 APK](https://github.com/ilijagosp/tastytunes-apk/releases/download/android-v0.13.32/tastytunes-v0.13.32-2026-12-20.apk)** · [Release notes and checksum](https://github.com/ilijagosp/tastytunes-apk/releases/tag/android-v0.13.32)

**Android phone.** Open the downloaded APK and tap **Install**. If Android asks, allow the app that opened the file to install apps. Allow notifications if you want to use the phone’s media controls.

**Android TV or Google TV.** Connect your TV to your computer using Android Debug Bridge (ADB). From the folder containing the downloaded APK, run the command below. Then open TastyTunes from the TV’s Apps screen. [Android’s ADB setup and installation guide](https://developer.android.com/tools/adb)

```sh
adb install -r tastytunes-v0.13.32-2026-12-20.apk
```

The cream-and-gold **tt** logo appears briefly on a charcoal background at startup.

Connect your phone or TV to the same home network as the streamer. TastyTunes can discover the streamer automatically. To connect by IP, open **Settings** using the sliders icon.

To build from source, see [Build the Android APK](#build-the-android-apk).

## What you can do

- Discover your player on the local network, or enter its IP address under the sliders icon.
- Browse and manage radio presets, browse USB music attached to the player, and view its playback queue.
- Queue, Presets, and USB Library use matching cards and typography on phones and TV. The current track is highlighted in the Queue, and USB Favorites use compact rows on phones.
- On phones, tap a Presets card to play the station or use its three-dot button to open the options.
- Use Now Playing and the Android media notification for playback controls and artwork. When TIDAL Connect playback is active, TastyTunes can show and control it.
- Follow USB track progress on your phone and TV, whichever device started playback, when the streamer supplies timing.
- Tap Play to wake a reachable player from network standby and request playback.

## Android TV remote controls

The landscape Now Playing screen shows cover art alongside the track details and playback controls. Radio shows a **LIVE** badge. USB and TIDAL Connect show track progress when the streamer supplies timing.

- **Up and Down** move between rows in the Queue, Presets, and USB Library.
- In Presets and the USB Library, a rounded gold outline follows the entire focused card. Press **OK** on the card to play the preset or open the folder.
- **Right** moves to the action on the same row, such as the star, Play, or preset options. **Left** returns to the row. **OK** activates the highlighted control.
- **Play Album** is the default selection in a USB album. Press **Down** from it to select the first track.
- **Back** closes a preset menu and returns focus to its options button. In USB folders, it returns to the previous location and restores focus and scroll position. At the top level of a list, Back returns focus to the tab bar.

### Full-screen artwork

Focus the artwork on Now Playing and press **OK once** to open the full-screen view. Press **OK** on **Scenes** to choose a scene. TastyTunes remembers your choice.

- **Cover** centers the album art on a full-screen blur that takes its colors from the artwork.
- **Library** displays the current album sleeve on a two-tier **Stacked Ovals** oak stand beside a decorative analog VU meter. The caption sits on the grey wall, aligned with the top of the sleeve. Long track titles scroll, and the progress bar has equal margins on each side of the grey panel. The needle animates during USB, radio, and TIDAL Connect playback. It settles when playback pauses or stops and stays at rest when reduced motion is enabled.

The caption shows the song title above the artist, with the progress bar and times for tracks with timing or a gold **LIVE** badge for radio. Press **Down** to hide the caption and **Up** to show it. Press **Back** to close the scene picker or return to Now Playing. On Now Playing, press **OK twice within half a second** on the artwork to retry the artwork search.

## Screenshots

### Android TV

These 1920 × 1080 captures use sample streamer data. The Library scene is from 0.13.32. The other TV captures are from an earlier version.

**Library scene**

![Android TV Library scene with the Sunrise sleeve on a two-tier oak stand, an amber VU meter, and track details on the grey wall](./docs/screenshots/tv-library-scene.png)

**Now Playing**

![Android TV Now Playing with album artwork, live radio details, and focus on Pause](./docs/screenshots/tv-now-playing.png)

**Radio presets**

![Android TV presets with focus on the first station’s options button](./docs/screenshots/tv-presets.png)

**USB Library**

![Android TV USB Library with a gold outline around the focused favorite artist row](./docs/screenshots/tv-usb-library.png)

### Android phone

The Queue and Presets screenshots show earlier phone layouts.

| Live radio | TIDAL Connect | USB playback |
| :---: | :---: | :---: |
| <img src="./docs/screenshots/now-playing-radio.jpg" width="220" alt="Now Playing with live radio, album art, and audio format details"> | <img src="./docs/screenshots/now-playing-tidal.jpg" width="220" alt="Now Playing with TIDAL Connect and a track progress bar"> | <img src="./docs/screenshots/now-playing-usb.jpg" width="220" alt="Now Playing with a USB track, album art, and FLAC format details"> |

| Playback queue | Radio presets | Preset actions |
| :---: | :---: | :---: |
| <img src="./docs/screenshots/queue.jpg" width="220" alt="Playback queue with the current track highlighted"> | <img src="./docs/screenshots/presets.jpg" width="220" alt="Saved internet radio presets on the AXN10"> | <img src="./docs/screenshots/preset-actions.jpg" width="220" alt="Preset menu with move, rename, and delete actions"> |

| USB favorites | USB album folders | USB album tracks |
| :---: | :---: | :---: |
| <img src="./docs/screenshots/usb-favorites.jpg" width="220" alt="USB storage and favorite artist folders"> | <img src="./docs/screenshots/usb-albums.jpg" width="220" alt="Artist folder with albums and cover thumbnails"> | <img src="./docs/screenshots/usb-album-tracks.jpg" width="220" alt="USB album track list with a Play album button"> |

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

The app talks to the streamer over the local network. For missing artwork, TastyTunes can send track or artist information to public artwork services such as Apple iTunes, MusicBrainz, Cover Art Archive, Wikidata, Wikimedia Commons and Radio Paradise.

For radio on phones, TV, and in the Android media notification, TastyTunes looks for the reported version first. It can retry without labels such as `(New Remixed)` and match featured credits and artist names across more scripts. The station’s title stays on screen. If a matching cover is unavailable or unreadable, TastyTunes checks another verified release before using an artist image or station logo.

For Android troubleshooting, open **Settings → Diagnostics** using the sliders icon. You can preview the report and choose **Copy** or **Share diagnostics**. The app retains up to 50 local events, for up to seven days. The report includes connection and playback status while excluding listening names, USB folder names, network names, IP addresses and artwork URLs. Sharing is initiated by you.

## Credits and license

Original TastyTunes desktop project © 2026 [Redacted Cat](https://redactedcat.com/) ([upstream source](https://github.com/mjoblin/tastytunes)). The Android port was developed and tested by [ilijagosp](https://github.com/ilijagosp), October–November 2026.

The source is distributed under **GPL-3.0-only**. See [LICENSE](LICENSE).
