'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }
function copyFile(source, target) {
  if (!fs.existsSync(source)) throw new Error(`Dependência não encontrada: ${source}. Execute npm install.`);
  ensureDir(path.dirname(target));
  fs.copyFileSync(source, target);
}

function main() {
  const leafletSource = path.join(root, 'node_modules', 'leaflet', 'dist');
  const leafletTarget = path.join(root, 'public', 'vendor', 'leaflet');
  ensureDir(leafletTarget);
  copyFile(path.join(leafletSource, 'leaflet.js'), path.join(leafletTarget, 'leaflet.js'));
  copyFile(path.join(leafletSource, 'leaflet.css'), path.join(leafletTarget, 'leaflet.css'));
  for (const file of ['marker-icon.png', 'marker-icon-2x.png', 'marker-shadow.png']) {
    copyFile(path.join(leafletSource, 'images', file), path.join(leafletTarget, 'images', file));
  }

  const socketCandidates = [
    path.join(root, 'node_modules', 'socket.io-client', 'dist', 'socket.io.min.js'),
    path.join(root, 'node_modules', 'socket.io-client', 'dist', 'socket.io.js')
  ];
  const socketSource = socketCandidates.find(fs.existsSync);
  if (!socketSource) throw new Error('socket.io-client não encontrado. Execute npm install.');
  copyFile(socketSource, path.join(root, 'public', 'vendor', 'socket.io', 'socket.io.min.js'));
  console.log('Assets locais do Leaflet e Socket.IO preparados.');
}

if (require.main === module) main();
module.exports = { main };
