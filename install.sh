#!/usr/bin/env bash
set -euo pipefail

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18+ is required."
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "npm is required."
  exit 1
fi

echo "Installing dependencies..."
npm install

echo "Building jobcli..."
npm run build

echo "Installing jobcli globally..."
npm install -g .

echo "Installing Playwright Chromium browser..."
npx playwright install chromium

echo "jobcli installation complete."
