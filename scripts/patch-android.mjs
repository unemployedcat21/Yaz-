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

export function patchAndroid({ root = ROOT, log = console.log } = {}) {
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

  log(`patch-android — bubble native kodu salındı (${copied.length} fayl`
    + `${manifestChanged ? ', manifest yeniləndi' : ''}`
    + `${activityChanged ? ', MainActivity yeniləndi' : ''}).`);
  return { patched: true, copied: copied.length, manifestChanged, activityChanged };
}

const isMain = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) patchAndroid();
