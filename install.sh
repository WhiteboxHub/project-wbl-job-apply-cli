#!/usr/bin/env bash
set -euo pipefail

ensure_node() {
  if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
    local major
    major="$(node -p "process.versions.node.split('.')[0]")"
    if [ "${major}" -ge 18 ]; then
      return 0
    fi
    echo "Node.js 18 or newer is required. Found $(node -v)."
  else
    echo "Node.js was not found."
  fi

  if command -v brew >/dev/null 2>&1; then
    echo "Installing Node.js with Homebrew..."
    brew install node
    return 0
  fi

  echo "Unable to auto-install Node.js. Install Node.js 18+ and rerun this script."
  exit 1
}

ensure_node

echo "Installing dependencies..."
npm install

echo "Building wbox..."
npm run build

echo "Installing wbox globally..."
npm install -g .

echo "Installing Playwright Chromium browser..."
npx playwright install chromium

echo "Note: if native keytar support is unavailable on this machine, wbox will fall back to a local encrypted secrets file."
echo "wbox installation complete."
