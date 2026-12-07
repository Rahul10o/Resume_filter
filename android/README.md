# HireSift Android APK

This is a small Android wrapper app for HireSift. It opens the live website
<https://hiresift.pythonanywhere.com> inside an Android WebView.

It is **not** a separate native rewrite of HireSift. The hiring features,
login, candidates, roles, and screening stay on the website. The Android app
adds a home-screen icon, WebView JavaScript/cookies/DOM storage, Android Back
button handling, and file-picker support for uploads such as resumes.

## App details

- App name: HireSift
- Package name: `com.rahul.hiresift`
- Version: `1.0` (version code `1`)
- Permission: Internet only
- Minimum Android: API 24 (Android 7.0)
- Target Android: API 34 (Android 14)

## Build

Requirements: JDK 17 and Android SDK command-line tools with
`platforms;android-34` and `build-tools;34.0.0` installed.

From this `android/` folder:

```bash
export JAVA_HOME=/path/to/jdk-17
export ANDROID_HOME=/path/to/android-sdk
bash build.sh
```

The script writes `build/HireSift.apk`. It uses only Android SDK tools
(`aapt2`, `javac`, `d8`, `zipalign`, `apksigner`), so the project stays small
and easy to read. There is no Gradle dependency tree to maintain.

## Signing limitation

The APK built for the college demo is **debug-signed**. Android may warn that
it is from an unknown developer when installing it manually. That is normal
for a debug/demo APK.

For Play Store or public release, create a private release keystore, keep it
and its passwords out of GitHub, build a release-signed APK/AAB, and test on a
real device. Do not commit any release keystore or password.
