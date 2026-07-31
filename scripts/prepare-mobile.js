'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { main: prepareVendors } = require('./vendor-assets');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');
const mobileDir = path.join(root, 'mobile', 'www');
const mobileConfigPath = path.join(root, 'mobile.config.json');

function copyDirectory(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyDirectory(from, to);
    else fs.copyFileSync(from, to);
  }
}

function cleanUrl(value) {
  const raw = String(value || '').trim().replace(/\/$/, '');
  if (!raw || raw.includes('SEU-SERVICO')) return '';
  const parsed = new URL(raw);
  if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(parsed.hostname)) {
    throw new Error('A URL pública do APK deve usar HTTPS.');
  }
  return parsed.origin;
}

function main() {
  prepareVendors();
  const config = JSON.parse(fs.readFileSync(mobileConfigPath, 'utf8'));
  const apiUrl = cleanUrl(process.env.CIRCULO360_API_URL || config.apiUrl);

  fs.rmSync(mobileDir, { recursive: true, force: true });
  copyDirectory(publicDir, mobileDir);

  const runtime = `(() => {\n  'use strict';\n  window.CIRCULO360_CONFIG = Object.freeze(${JSON.stringify({
    version: '5.4.0',
    defaultApiUrl: apiUrl,
    forceApiUrl: config.forceApiUrl === true,
    allowServerChange: config.allowServerChange !== false,
    backgroundTracking: config.backgroundTracking !== false,
    distanceFilterMeters: Number(config.distanceFilterMeters || 10),
    backgroundTitle: config.backgroundTitle || 'Círculo360 activo',
    backgroundMessage: config.backgroundMessage || 'A localização está a ser partilhada com os seus círculos.'
  }, null, 2)});\n})();\n`;
  fs.writeFileSync(path.join(mobileDir, 'js', 'runtime-config.js'), runtime);

  esbuild.buildSync({
    entryPoints: [path.join(root, 'mobile', 'native-bridge.entry.js')],
    bundle: true,
    minify: true,
    platform: 'browser',
    format: 'iife',
    target: ['chrome60'],
    outfile: path.join(mobileDir, 'js', 'native-bridge.js'),
    legalComments: 'none'
  });

  const mobileIndexPath = path.join(mobileDir, 'index.html');
  let mobileIndex = fs.readFileSync(mobileIndexPath, 'utf8');
  mobileIndex = mobileIndex.replace(
    '<script src="./js/runtime-config.js?v=5.4.0"></script>',
    '<script src="./js/runtime-config.js?v=5.4.0"></script>\n  <script src="./js/native-bridge.js?v=5.4.0"></script>'
  );
  fs.writeFileSync(mobileIndexPath, mobileIndex);
  fs.rmSync(path.join(mobileDir, 'sw.js'), { force: true });
  fs.rmSync(path.join(mobileDir, 'reset-cache.html'), { force: true });
  console.log(`Frontend Android preparado em mobile/www${apiUrl ? ` para ${apiUrl}` : ' com configuração de servidor no primeiro arranque'}.`);
}

main();
