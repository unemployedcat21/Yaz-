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
import { patchAndroid } from '../scripts/patch-android.mjs';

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
