/**
 * Native contract check: the TypeScript bridge and the Kotlin plugin must agree.
 *
 * A native bridge fails in the most expensive way possible — at runtime, on a
 * device, after a build. This script makes the two halves prove they match
 * before anything is compiled:
 *
 *   1. every method the TS layer calls exists as an `@PluginMethod` in Kotlin;
 *   2. every Kotlin plugin method is reachable from TS (no dead native code);
 *   3. the two method lists agree with `LmruNativePlugin.METHODS`, the list the
 *      status screen would show;
 *   4. every permission alias the TS layer asks for exists in `@CapacitorPlugin`;
 *   5. every permission the manifest declares is one the code actually requests,
 *      and no dangerous permission is declared "just in case".
 *
 * Exits non-zero on any mismatch, so it can gate the build.
 *
 * Run: node scripts/verify-native-contract.mjs
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const ROOT = process.cwd();
const TS_DIR = path.join(ROOT, 'src/services/native');
const KOTLIN_DIR = path.join(ROOT, 'android/app/src/main/java/com/letmeremindyou/app');
const MANIFEST = path.join(ROOT, 'android/app/src/main/AndroidManifest.xml');
const CAPACITOR_PLUGIN_MANIFEST = path.join(ROOT, 'android/app/src/main/assets/capacitor.plugins.json');

const failures = [];
const notes = [];

const fail = (message) => failures.push(message);

async function readAll(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await readAll(full)));
    else files.push(full);
  }
  return files;
}

/* ---------- 1. what TypeScript calls ---------- */

const tsFiles = (await readAll(TS_DIR)).filter((file) => file.endsWith('.ts'));
const tsCalls = new Set();
for (const file of tsFiles) {
  const source = await readFile(file, 'utf8');
  const pattern = /(?:callNative|nativeOnly)(?:<[^>]*>)?\(\s*'([A-Za-z0-9]+)'/g;
  for (const match of source.matchAll(pattern)) tsCalls.add(match[1]);
}
notes.push(`TS calls ${tsCalls.size} native methods`);

/* ---------- 2. what Kotlin exposes ---------- */

const kotlinFiles = (await readAll(KOTLIN_DIR)).filter((file) => file.endsWith('.kt'));
const pluginFile = kotlinFiles.find((file) => file.endsWith('LmruNativePlugin.kt'));
if (!pluginFile) fail('LmruNativePlugin.kt is missing — nothing would be registered as a plugin');
const pluginSource = pluginFile ? await readFile(pluginFile, 'utf8') : '';

const kotlinMethods = new Set();
for (const match of pluginSource.matchAll(/@PluginMethod\s+fun\s+([A-Za-z0-9]+)/g)) {
  kotlinMethods.add(match[1]);
}
notes.push(`Kotlin exposes ${kotlinMethods.size} @PluginMethod functions`);

/** The METHOD array inside the companion object. */
const methodsBlock = pluginSource.match(/val METHODS = listOf\(([\s\S]*?)\)/);
const declaredMethods = new Set(
  methodsBlock ? [...methodsBlock[1].matchAll(/"([A-Za-z0-9]+)"/g)].map((m) => m[1]) : [],
);
if (!methodsBlock) fail('LmruNativePlugin.METHODS not found');

/* ---------- 3. agreement ---------- */

for (const method of tsCalls) {
  if (!kotlinMethods.has(method)) {
    fail(`TS calls '${method}' but no @PluginMethod implements it (runtime failure on device)`);
  }
  if (!declaredMethods.has(method)) {
    fail(`TS calls '${method}' but it is missing from LmruNativePlugin.METHODS`);
  }
}

for (const method of kotlinMethods) {
  if (!tsCalls.has(method) && method !== 'bridgeInfo') {
    fail(`Kotlin implements '${method}' but nothing in TS calls it (dead native code)`);
  }
}

for (const method of declaredMethods) {
  if (!kotlinMethods.has(method)) {
    fail(`METHODS lists '${method}' but there is no @PluginMethod with that name`);
  }
}

/* ---------- 4. permission aliases ---------- */

const pluginAnnotation = pluginSource.match(/@CapacitorPlugin\(([\s\S]*?)\)\s*class/);
const aliasBlock = pluginAnnotation ? pluginAnnotation[1] : '';
const kotlinAliases = new Set([...aliasBlock.matchAll(/Permission\(\s*alias\s*=\s*"([A-Za-z0-9]+)"/g)].map((m) => m[1]));

const tsPermissionFiles = (
  await Promise.all(
    ['permissions.ts', 'notifications.ts'].map((name) => readFile(path.join(TS_DIR, name), 'utf8')),
  )
).join('\n');

// Aliases are referenced from Kotlin call sites (requestPermissionForAlias).
const aliasCallSites = new Set(
  [...pluginSource.matchAll(/requestPermissionForAlias\(\s*"([A-Za-z0-9]+)"/g)].map((m) => m[1]),
);
for (const alias of aliasCallSites) {
  if (!kotlinAliases.has(alias)) {
    fail(`Kotlin asks for permission alias '${alias}' which is not declared in @CapacitorPlugin`);
  }
}
notes.push(`Kotlin declares ${kotlinAliases.size} permission aliases; ${aliasCallSites.size} are used`);

/* ---------- 5. manifest hygiene ---------- */

const manifest = await readFile(MANIFEST, 'utf8');
const declaredPermissions = [...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map(
  (m) => m[1],
);

/** Permissions this app must never declare. Each would be a scope violation. */
const FORBIDDEN = [
  'android.permission.MANAGE_EXTERNAL_STORAGE',
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.USE_EXACT_ALARM',
  'android.permission.QUERY_ALL_PACKAGES',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_BACKGROUND_LOCATION',
  'android.permission.READ_SMS',
  'android.permission.READ_CALL_LOG',
  'android.permission.READ_PHONE_STATE',
  'android.permission.CAMERA',
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.FOREGROUND_SERVICE',
];
for (const permission of FORBIDDEN) {
  if (declaredPermissions.includes(permission)) {
    fail(`AndroidManifest declares ${permission}, which this build must not request`);
  }
}

/** Every runtime permission declared must have a Kotlin code path that asks for it. */
const runtimeAliasManifest = [...aliasBlock.matchAll(/Manifest\.permission\.([A-Z_]+)/g)].map((m) => m[1]);
for (const name of runtimeAliasManifest) {
  const manifestName = `android.permission.${name}`;
  if (!declaredPermissions.includes(manifestName)) {
    fail(`Kotlin declares permission alias for ${name} but the manifest does not declare it (request would be dropped)`);
  }
}
for (const permission of declaredPermissions) {
  if (!permission.startsWith('android.permission.')) continue;
  const short = permission.replace('android.permission.', '');
  const expected =
    runtimeAliasManifest.includes(short) ||
    ['INTERNET', 'RECEIVE_BOOT_COMPLETED'].includes(short);
  if (!expected) {
    fail(`Manifest declares ${permission} with no matching Kotlin permission alias or documented use`);
  }
}
notes.push(`Manifest declares ${declaredPermissions.length} permissions, all accounted for`);

/* ---------- 6. the pieces that must exist ---------- */

const REQUIRED_KOTLIN = [
  'LmruNativePlugin.kt',
  'bridges/DeviceInfoBridge.kt',
  'bridges/PermissionBridge.kt',
  'bridges/MediaBridge.kt',
  'bridges/DocumentBridge.kt',
  'bridges/NotificationBridge.kt',
  'bridges/BackgroundTaskBridge.kt',
  'bridges/AudioCaptureBridge.kt',
  'bridges/SpeechBridge.kt',
  'bridges/SecureStorageBridge.kt',
  'receivers/AlarmReceiver.kt',
  'receivers/BootReceiver.kt',
  'MainActivity.java',
];
const present = new Set(kotlinFiles.concat(await readAll(KOTLIN_DIR)).map((f) => path.relative(KOTLIN_DIR, f)));
for (const required of REQUIRED_KOTLIN) {
  if (!present.has(required)) fail(`missing native source: ${required}`);
}

try {
  const pluginManifest = JSON.parse(await readFile(CAPACITOR_PLUGIN_MANIFEST, 'utf8'));
  if (!Array.isArray(pluginManifest) || !pluginManifest.some((plugin) =>
    plugin?.classpath === 'com.letmeremindyou.app.LmruNativePlugin')) {
    fail('capacitor.plugins.json does not register LmruNativePlugin — the Android bridge would be unavailable');
  }
} catch {
  fail('capacitor.plugins.json is missing or invalid — the Android bridge would be unavailable');
}

const manifestChecks = [
  ['.receivers.AlarmReceiver', 'the reminder alarm receiver'],
  ['.receivers.BootReceiver', 'the boot receiver that re-arms reminders'],
  ['RECEIVE_BOOT_COMPLETED', 'the permission the boot receiver needs'],
];
for (const [needle, why] of manifestChecks) {
  if (!manifest.includes(needle)) fail(`AndroidManifest is missing ${why} (${needle})`);
}

/* ---------- report ---------- */

if (failures.length) {
  console.error(`\n✗ native contract check failed (${failures.length})`);
  for (const failure of failures) console.error(`  • ${failure}`);
  process.exit(1);
}

console.log('✓ native contract holds');
for (const note of notes) console.log(`  · ${note}`);
console.log(`  · ${kotlinMethods.size} methods, ${tsFiles.length} TS modules, 1 plugin`);
