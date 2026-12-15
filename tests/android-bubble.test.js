// tests/android-bubble.test.js — cross-app bubble patching + wiring.
// The Android project is generated in CI; these tests prove the patch
// script lands the native bubble into a generated-shaped tree, is
// idempotent, and that Capacitor hooks (not a workflow edit) trigger it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  patchAndroid, patchBuildGradle, resolveVersionCode,
} from '../scripts/patch-android.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fixtureAndroid(tmp) {
  const main = path.join(tmp, 'android', 'app', 'src', 'main');
  fs.mkdirSync(path.join(main, 'java', 'az', 'yazi', 'app'), { recursive: true });
  fs.writeFileSync(path.join(main, 'AndroidManifest.xml'), `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="@string/app_name">
        <activity android:name=".MainActivity" android:exported="true" />
    </application>
    <uses-permission android:name="android.permission.INTERNET" />
</manifest>
`);
  fs.writeFileSync(
    path.join(main, 'java', 'az', 'yazi', 'app', 'MainActivity.java'),
    'package az.yazi.app;\n\nimport com.getcapacitor.BridgeActivity;\n\n'
    + 'public class MainActivity extends BridgeActivity {}\n');
  // Shaped like the real Capacitor 7 app/build.gradle template.
  fs.writeFileSync(path.join(tmp, 'android', 'app', 'build.gradle'), `apply plugin: 'com.android.application'

android {
    namespace "az.yazi.app"
    compileSdk rootProject.ext.compileSdkVersion
    defaultConfig {
        applicationId "az.yazi.app"
        minSdkVersion rootProject.ext.minSdkVersion
        targetSdkVersion rootProject.ext.targetSdkVersion
        versionCode 1
        versionName "1.0"
    }
    buildTypes {
        release {
            minifyEnabled false
        }
    }
}
`);
  fs.cpSync(path.join(ROOT, 'android-native'), path.join(tmp, 'android-native'),
    { recursive: true });
  return main;
}

test('patch-android lands bubble, manifest entries, plugin registration', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yazi-bubble-'));
  try {
    const main = fixtureAndroid(tmp);
    const first = patchAndroid({ root: tmp, log: () => {} });
    assert.equal(first.patched, true);
    assert.equal(first.manifestChanged, true);
    assert.equal(first.activityChanged, true);

    const manifest = fs.readFileSync(path.join(main, 'AndroidManifest.xml'), 'utf8');
    assert.match(manifest, /SYSTEM_ALERT_WINDOW/);
    assert.match(manifest, /YaziAccessibilityService/);
    assert.match(manifest, /BIND_ACCESSIBILITY_SERVICE/);
    assert.match(manifest, /@xml\/yazi_accessibility_service/);

    const activity = fs.readFileSync(
      path.join(main, 'java', 'az', 'yazi', 'app', 'MainActivity.java'), 'utf8');
    assert.match(activity, /registerPlugin\(YaziBubblePlugin\.class\)/);

    for (const file of [
      'java/az/yazi/app/bubble/YaziAccessibilityService.java',
      'java/az/yazi/app/bubble/BubbleOverlay.java',
      'java/az/yazi/app/bubble/OnDeviceChecker.java',
      'java/az/yazi/app/bubble/YaziBubblePlugin.java',
      'res/xml/yazi_accessibility_service.xml',
      'res/values/yazi_strings.xml',
    ]) {
      assert.ok(fs.existsSync(path.join(main, file)), `${file} copied`);
    }

    // Idempotent: second run changes no manifest/activity content.
    const before = fs.readFileSync(path.join(main, 'AndroidManifest.xml'), 'utf8');
    const second = patchAndroid({ root: tmp, log: () => {} });
    assert.equal(second.manifestChanged, false);
    assert.equal(second.activityChanged, false);
    assert.equal(
      fs.readFileSync(path.join(main, 'AndroidManifest.xml'), 'utf8'), before);
    assert.equal((before.match(/SYSTEM_ALERT_WINDOW/g) || []).length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('patch-android is a no-op without an android project', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yazi-noandroid-'));
  try {
    assert.deepEqual(
      patchAndroid({ root: tmp, log: () => {} }),
      { patched: false, reason: 'no-android' });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Capacitor hooks trigger the patch — no workflow edit needed', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['capacitor:sync:after'], 'node scripts/patch-android.mjs');
  assert.equal(pkg.scripts['capacitor:copy:after'], 'node scripts/patch-android.mjs');
});

test('native checker reads the same dictionary asset and skips passwords', () => {
  const checker = fs.readFileSync(path.join(
    ROOT, 'android-native/java/az/yazi/app/bubble/OnDeviceChecker.java'), 'utf8');
  assert.match(checker, /public\/dict\/az-compact\.txt/);
  const service = fs.readFileSync(path.join(
    ROOT, 'android-native/java/az/yazi/app/bubble/YaziAccessibilityService.java'), 'utf8');
  assert.match(service, /isPassword\(\)/);
  assert.match(service, /ACTION_SET_TEXT/);
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(app, /YaziBubble/);
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(html, /Başqa proqramlarda bubble/);
  assert.match(html, /mətn heç yerə göndərilmir/);
});

test('stable debug signing + versionCode land in build.gradle, idempotent', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yazi-signing-'));
  try {
    fixtureAndroid(tmp);
    const env = { GITHUB_RUN_NUMBER: '42' };
    const first = patchAndroid({ root: tmp, log: () => {}, env });
    assert.equal(first.versionCode, 42);
    assert.equal(first.gradleChanged, true);
    assert.equal(first.keystoreChanged, true);

    const gradlePath = path.join(tmp, 'android', 'app', 'build.gradle');
    const gradle = fs.readFileSync(gradlePath, 'utf8');
    assert.match(gradle, /versionCode 42/);
    assert.match(gradle, /versionName "1\.0\.42"/);
    assert.match(gradle, /signingConfigs \{/);
    assert.match(gradle, /storeFile file\('yazi-debug\.keystore'\)/);
    assert.match(gradle, /keyAlias 'androiddebugkey'/);
    assert.match(gradle, /storeType 'PKCS12'/);
    assert.match(gradle, /debug \{\s+signingConfig signingConfigs\.debug/);
    assert.match(gradle, /applicationId "az\.yazi\.app"/);

    // Keystore decoded byte-for-byte from the committed base64.
    const committed = Buffer.from(
      fs.readFileSync(path.join(ROOT, 'android-native', 'debug.keystore.b64'), 'utf8')
        .replace(/\s+/g, ''), 'base64');
    const decoded = fs.readFileSync(
      path.join(tmp, 'android', 'app', 'yazi-debug.keystore'));
    assert.ok(decoded.equals(committed));
    assert.equal(decoded[0], 0x30); // PKCS12 ASN.1 SEQUENCE

    // Same run number again: nothing changes, no duplicate blocks.
    const second = patchAndroid({ root: tmp, log: () => {}, env });
    assert.equal(second.gradleChanged, false);
    assert.equal(second.keystoreChanged, false);
    const again = fs.readFileSync(gradlePath, 'utf8');
    assert.equal(again, gradle);
    assert.equal((again.match(/signingConfigs \{/g) || []).length, 1);

    // Next CI build: only the version moves, signature stays stable.
    const third = patchAndroid({
      root: tmp, log: () => {}, env: { GITHUB_RUN_NUMBER: '43' },
    });
    assert.equal(third.versionCode, 43);
    const bumped = fs.readFileSync(gradlePath, 'utf8');
    assert.match(bumped, /versionCode 43/);
    assert.equal((bumped.match(/signingConfigs \{/g) || []).length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveVersionCode: CI run number wins, local falls back to time', () => {
  assert.equal(resolveVersionCode({ GITHUB_RUN_NUMBER: '7' }, 0), 7);
  assert.equal(resolveVersionCode({}, 60000 * 12345), 12345);
  assert.equal(resolveVersionCode({ GITHUB_RUN_NUMBER: 'junk' }, 60000 * 9), 9);
  assert.equal(resolveVersionCode({ GITHUB_RUN_NUMBER: '0' }, 60000 * 9), 9);
});

test('patchBuildGradle refuses a gradle file it does not understand', () => {
  assert.throws(() => patchBuildGradle('android {}', 5), /versionCode/);
});
