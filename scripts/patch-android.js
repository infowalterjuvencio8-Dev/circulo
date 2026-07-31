'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const androidRoot = path.join(root, 'android');
const manifestPath = path.join(androidRoot, 'app', 'src', 'main', 'AndroidManifest.xml');

function addPermission(xml, permission) {
  if (xml.includes(`android.permission.${permission}`)) return xml;
  return xml.replace('</manifest>', `    <uses-permission android:name="android.permission.${permission}" />\n</manifest>`);
}

function main() {
  if (!fs.existsSync(manifestPath)) {
    throw new Error('Projecto Android ainda não existe. Execute npm run android:init.');
  }
  let xml = fs.readFileSync(manifestPath, 'utf8');
  const permissions = [
    'INTERNET',
    'ACCESS_NETWORK_STATE',
    'ACCESS_COARSE_LOCATION',
    'ACCESS_FINE_LOCATION',
    'ACCESS_BACKGROUND_LOCATION',
    'FOREGROUND_SERVICE',
    'FOREGROUND_SERVICE_LOCATION',
    'POST_NOTIFICATIONS',
    'WAKE_LOCK'
  ];
  for (const permission of permissions) xml = addPermission(xml, permission);
  if (!xml.includes('android.hardware.location.gps')) {
    xml = xml.replace('</manifest>', '    <uses-feature android:name="android.hardware.location.gps" android:required="false" />\n</manifest>');
  }
  fs.writeFileSync(manifestPath, xml);

  const stringsPath = path.join(androidRoot, 'app', 'src', 'main', 'res', 'values', 'strings.xml');
  if (fs.existsSync(stringsPath)) {
    let strings = fs.readFileSync(stringsPath, 'utf8');
    strings = strings.replace(/<string name="app_name">[\s\S]*?<\/string>/, '<string name="app_name">Círculo360</string>');
    strings = strings.replace(/<string name="title_activity_main">[\s\S]*?<\/string>/, '<string name="title_activity_main">Círculo360</string>');
    strings = strings.replace(/<string name="custom_url_scheme">[\s\S]*?<\/string>/, '<string name="custom_url_scheme">mz.co.circulo360.app</string>');
    fs.writeFileSync(stringsPath, strings);
  }

  const valuesDir = path.join(androidRoot, 'app', 'src', 'main', 'res', 'values');
  fs.mkdirSync(valuesDir, { recursive: true });
  const bgStrings = path.join(valuesDir, 'circulo360_strings.xml');
  fs.writeFileSync(bgStrings, `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="circulo360_location_reason">O Círculo360 usa a localização para partilhar a sua posição e registar viagens nos círculos escolhidos, inclusive com a aplicação em segundo plano.</string>\n    <string name="capacitor_background_geolocation_notification_channel_name">Localização do Círculo360</string>\n    <string name="capacitor_background_geolocation_notification_icon">drawable/ic_stat_circulo360</string>\n    <string name="capacitor_background_geolocation_notification_color">#0F6FFF</string>\n</resources>\n`);

  const drawableDir = path.join(androidRoot, 'app', 'src', 'main', 'res', 'drawable');
  fs.mkdirSync(drawableDir, { recursive: true });
  fs.writeFileSync(path.join(drawableDir, 'ic_stat_circulo360.xml'), `<?xml version="1.0" encoding="utf-8"?>\n<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">\n    <path android:fillColor="#FFFFFFFF" android:pathData="M12,2A7,7 0,0 0,5 9c0,5.25 7,13 7,13s7,-7.75 7,-13a7,7 0,0 0,-7,-7zM12,6a3,3 0,1 1,0 6a3,3 0,0 1,0 -6z"/>\n</vector>\n`);
  console.log('Permissões, notificação persistente e identidade Android aplicadas.');
}

main();
