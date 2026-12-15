// scripts/patch-android.mjs
//
// The Android project is generated fresh by Capacitor in CI
// (cap add android + cap sync android) and never committed. This script
// patches the cross-app bubble (Accessibility Service + overlay) into
// that generated project from the committed android-native/ sources:
//
//   android-native/java/**  -> android/app/src/main/java/**
//   android-native/res/**   -> android/app/src/main/res/**
//   AndroidManifest.xml     -> SYSTEM_ALERT_WINDOW permission +
//                              accessibility service declaration
//   MainActivity.java       -> register the YaziBubble Capacitor plugin
//   app/build.gradle        -> stable debug signing (committed throwaway
//                              debug keystore, see android-native/README.md)
//                              + versionCode from GITHUB_RUN_NUMBER, so
//                              every CI APK installs over the previous one
//                              instead of "App not installed"
//
// It runs automatically through Capacitor's own package.json hooks
// ("capacitor:sync:after" / "capacitor:copy:after"), so the CI workflow
// needs NO edit: cap sync in CI triggers this after copying web assets.
// Idempotent: running it twice changes nothing the second time.
// If android/ does not exist (web-only checkout), it logs and exits 0.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SERVICE_SNIPPET = `
        <!-- Yazı cross-app bubble (patched by scripts/patch-android.mjs) -->
        <service
            android:name=".bubble.YaziAccessibilityService"
            android:label="@string/yazi_bubble_label"
            android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE"
            android:exported="true">
            <intent-filter>
                <action android:name="android.accessibilityservice.AccessibilityService" />
            </intent-filter>
            <meta-data
                android:name="android.accessibilityservice"
                android:resource="@xml/yazi_accessibility_service" />
        </service>
`;

export const DEBUG_KEYSTORE_B64 = 'debug.keystore.b64';
export const DEBUG_KEYSTORE_FILE = 'yazi-debug.keystore';

// Every CI runner used to generate a fresh debug keystore, so each APK
// was signed with a different key and Android refused to install it over
// the previous build ("App not installed"). The committed keystore is a
// throwaway DEBUG-ONLY key (password "android", like every Android debug
// key) so sideload builds share one stable signature. Never use it for
// a release / Play Store build. See android-native/README.md.
const SIGNING_SNIPPET = `    // Yazı stable debug signing (patched by scripts/patch-android.mjs)
    signingConfigs {
        debug {
            storeFile file('${DEBUG_KEYSTORE_FILE}')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
            storeType 'PKCS12'
        }
    }
`;

// versionCode must grow every build or Android treats the APK as the
// same/older version. CI: GITHUB_RUN_NUMBER. Local: minutes since epoch
// (fits versionCode's 2.1e9 cap, always increasing).
export function resolveVersionCode(env = process.env, now = Date.now()) {
  const run = Number.parseInt(env.GITHUB_RUN_NUMBER ?? '', 10);
  if (Number.isInteger(run) && run > 0) return run;
  return Math.floor(now / 60000);
}

export function patchBuildGradle(gradle, versionCode) {
  let out = gradle;
  if (!/versionCode\s+\d+/.test(out) || !/versionName\s+"[^"]*"/.test(out)) {
    throw new Error('patch-android: app/build.gradle-da versionCode/versionName tapılmadı');
  }
  out = out
    .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
    .replace(/versionName\s+"[^"]*"/, `versionName "1.0.${versionCode}"`);
  if (!out.includes('Yazı stable debug signing')) {
    if (!out.includes('    buildTypes {')) {
      throw new Error('patch-android: app/build.gradle-da buildTypes tapılmadı');
    }
    out = out.replace('    buildTypes {', `${SIGNING_SNIPPET}    buildTypes {`);
  }
  if (!out.includes('signingConfig signingConfigs.debug')) {
    out = out.replace(
      '    buildTypes {\n',
      '    buildTypes {\n'
      + '        debug {\n'
      + '            signingConfig signingConfigs.debug\n'
      + '        }\n',
    );
  }
  return out;
}

function copyTree(from, to, copied) {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dst, copied);
    else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
      copied.push(dst);
    }
  }
}

export function patchAndroid({
  root = ROOT, log = console.log, env = process.env, now = Date.now(),
} = {}) {
  const mainDir = path.join(root, 'android', 'app', 'src', 'main');
  if (!fs.existsSync(mainDir)) {
    log('patch-android — android/ yoxdur, keçilir (web-only checkout).');
    return { patched: false, reason: 'no-android' };
  }
  const nativeDir = path.join(root, 'android-native');
  const copied = [];
  copyTree(path.join(nativeDir, 'java'), path.join(mainDir, 'java'), copied);
  copyTree(path.join(nativeDir, 'res'), path.join(mainDir, 'res'), copied);

  // AndroidManifest: overlay permission + accessibility service.
  const manifestPath = path.join(mainDir, 'AndroidManifest.xml');
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  let manifestChanged = false;
  if (!manifest.includes('SYSTEM_ALERT_WINDOW')) {
    manifest = manifest.replace(
      '</manifest>',
      '    <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />\n</manifest>',
    );
    manifestChanged = true;
  }
  if (!manifest.includes('YaziAccessibilityService')) {
    manifest = manifest.replace('</application>', `${SERVICE_SNIPPET}    </application>`);
    manifestChanged = true;
  }
  if (manifestChanged) fs.writeFileSync(manifestPath, manifest, 'utf8');

  // MainActivity: register the settings bridge plugin.
  const activityPath = path.join(
    mainDir, 'java', 'az', 'yazi', 'app', 'MainActivity.java');
  let activityChanged = false;
  if (fs.existsSync(activityPath)) {
    let activity = fs.readFileSync(activityPath, 'utf8');
    if (!activity.includes('YaziBubblePlugin')) {
      activity = activity
        .replace(
          'import com.getcapacitor.BridgeActivity;',
          'import com.getcapacitor.BridgeActivity;\n'
          + 'import android.os.Bundle;\n'
          + 'import az.yazi.app.bubble.YaziBubblePlugin;',
        )
        .replace(
          /public class MainActivity extends BridgeActivity \{[^}]*\}/,
          'public class MainActivity extends BridgeActivity {\n'
          + '    @Override\n'
          + '    public void onCreate(Bundle savedInstanceState) {\n'
          + '        registerPlugin(YaziBubblePlugin.class);\n'
          + '        super.onCreate(savedInstanceState);\n'
          + '    }\n'
          + '}',
        );
      fs.writeFileSync(activityPath, activity, 'utf8');
      activityChanged = true;
    }
  }

  // Stable debug signing + growing versionCode (install-over fix).
  // Fail loudly here rather than shipping another uninstallable APK.
  const appDir = path.join(root, 'android', 'app');
  const gradlePath = path.join(appDir, 'build.gradle');
  if (!fs.existsSync(gradlePath)) {
    throw new Error('patch-android: android/app/build.gradle tapılmadı');
  }
  const b64Path = path.join(nativeDir, DEBUG_KEYSTORE_B64);
  const keystore = Buffer.from(
    fs.readFileSync(b64Path, 'utf8').replace(/\s+/g, ''), 'base64');
  // PKCS12 is an ASN.1 SEQUENCE: first byte 0x30. Anything else means the
  // committed base64 is corrupt — stop the build instead of signing junk.
  if (keystore.length < 512 || keystore[0] !== 0x30) {
    throw new Error('patch-android: debug keystore base64 korruptdur');
  }
  const keystorePath = path.join(appDir, DEBUG_KEYSTORE_FILE);
  const keystoreChanged = !fs.existsSync(keystorePath)
    || !fs.readFileSync(keystorePath).equals(keystore);
  if (keystoreChanged) fs.writeFileSync(keystorePath, keystore);

  const versionCode = resolveVersionCode(env, now);
  const gradleBefore = fs.readFileSync(gradlePath, 'utf8');
  const gradleAfter = patchBuildGradle(gradleBefore, versionCode);
  const gradleChanged = gradleAfter !== gradleBefore;
  if (gradleChanged) fs.writeFileSync(gradlePath, gradleAfter, 'utf8');
  // Self-check: prove the patch really landed before Gradle runs.
  const verify = fs.readFileSync(gradlePath, 'utf8');
  if (!verify.includes('signingConfig signingConfigs.debug')
    || !verify.includes(`versionCode ${versionCode}`)
    || !fs.existsSync(keystorePath)) {
    throw new Error('patch-android: signing/version patch yoxlamadan keçmədi');
  }

  log(`patch-android — bubble native kodu salındı (${copied.length} fayl`
    + `${manifestChanged ? ', manifest yeniləndi' : ''}`
    + `${activityChanged ? ', MainActivity yeniləndi' : ''}`
    + `, stabil debug imza + versionCode ${versionCode}).`);
  return {
    patched: true,
    copied: copied.length,
    manifestChanged,
    activityChanged,
    gradleChanged,
    keystoreChanged,
    versionCode,
  };
}

const isMain = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) patchAndroid();
