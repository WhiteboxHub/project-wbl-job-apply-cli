$ErrorActionPreference = "Stop"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js 18+ is required."
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Error "npm is required."
}

Write-Host "Installing dependencies..."
npm install

Write-Host "Building jobcli..."
npm run build

Write-Host "Installing jobcli globally..."
npm install -g .

Write-Host "Installing Playwright Chromium browser..."
npx playwright install chromium

Write-Host "jobcli installation complete."
