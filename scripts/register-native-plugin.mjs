#!/usr/bin/env node
/**
 * Keep the app's local Capacitor plugin in the generated Android plugin manifest.
 * `cap sync android` regenerates capacitor.plugins.json from npm packages and
 * does not know about this source-local Kotlin plugin, so run this immediately
 * after sync. Android's PluginManager then loads it before the WebView starts.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.resolve(here, '../android/app/src/main/assets/capacitor.plugins.json');
const localPlugin = {
  pkg: 'lmru-native',
  classpath: 'com.letmeremindyou.app.LmruNativePlugin',
};

let plugins;
try {
  plugins = JSON.parse(await readFile(manifestPath, 'utf8'));
} catch (error) {
  throw new Error(`Cannot read generated Capacitor plugin manifest at ${manifestPath}`, { cause: error });
}
if (!Array.isArray(plugins)) throw new Error('capacitor.plugins.json must contain a JSON array');

const filtered = plugins.filter((plugin) => plugin?.classpath !== localPlugin.classpath);
filtered.push(localPlugin);
await writeFile(manifestPath, `${JSON.stringify(filtered, null, 2)}\n`);
console.log(`Registered ${localPlugin.classpath} in capacitor.plugins.json`);
