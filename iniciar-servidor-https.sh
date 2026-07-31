#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
if [ ! -d node_modules/leaflet ]; then
  echo "A instalar ou actualizar dependências..."
  npm install
fi
[ -f .env ] || cp .env.example .env
npm run https
