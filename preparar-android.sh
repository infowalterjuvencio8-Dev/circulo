#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
npm install
npm run android:init
npx cap open android
