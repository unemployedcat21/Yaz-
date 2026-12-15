# android-native — committed native sources for the generated Android project

The Android project itself is generated fresh in CI by Capacitor and never
committed. `scripts/patch-android.mjs` (Capacitor sync/copy hooks) copies
these sources into it:

- `java/**` → `android/app/src/main/java/**` (cross-app bubble)
- `res/**` → `android/app/src/main/res/**`
- `debug.keystore.b64` → decoded to `android/app/yazi-debug.keystore`,
  wired as the **debug** signing config in `app/build.gradle`, together
  with a `versionCode` taken from `GITHUB_RUN_NUMBER`.

## ⚠️ debug.keystore.b64 is a throwaway DEBUG key — never a release key

Every GitHub Actions runner used to generate a fresh debug keystore, so
each CI APK had a different signature and Android refused to install it
over the previous build ("App not installed"). This keystore exists only
so personal sideload debug builds share one stable signature and update
in place. Its password is `android` (the standard debug password) and it
is committed in the open on purpose: it protects nothing.

**Never** sign a release / Play Store build with it, and never reuse it
for anything that matters. A real release needs its own private keystore
kept out of git.

First install of a build signed with this key: uninstall the old Yazı
once (it was signed with a random runner key), then install. After that,
newer builds install over the top normally.
