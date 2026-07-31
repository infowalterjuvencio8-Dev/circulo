#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
npm run android:debug
printf '\nAPK: android/app/build/outputs/apk/debug/app-debug.apk\n'
