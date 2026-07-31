'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const mode = process.argv[2] === 'release' ? 'release' : 'debug';
const isWindows = process.platform === 'win32';

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell: isWindows });
  if (result.status !== 0) process.exit(result.status || 1);
}

if (!fs.existsSync(path.join(root, 'node_modules'))) run('npm', ['install']);
run('npm', ['run', 'mobile:prepare']);
if (!fs.existsSync(path.join(root, 'android'))) {
  run('npx', ['cap', 'add', 'android']);
}
run('node', ['scripts/patch-android.js']);
run('npx', ['cap', 'sync', 'android']);
run('node', ['scripts/patch-android.js']);

const androidDir = path.join(root, 'android');
const gradle = isWindows ? 'gradlew.bat' : './gradlew';
run(gradle, [mode === 'release' ? 'assembleRelease' : 'assembleDebug'], androidDir);

const apk = mode === 'release'
  ? path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release-unsigned.apk')
  : path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
console.log(`\nAPK gerado: ${apk}`);
if (mode === 'release') console.log('O APK release é não assinado. Configure o keystore antes de distribuir ou publicar.');
