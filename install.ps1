$ErrorActionPreference = "Stop"

function Ensure-Node {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  $npmCmd = Get-Command npm -ErrorAction SilentlyContinue

  if ($nodeCmd -and $npmCmd) {
    $nodeVersion = [Version]((node -v).TrimStart("v"))
    if ($nodeVersion.Major -ge 18) {
      return
    }
    Write-Host "Node.js 18 or newer is required. Found $(node -v)."
  } else {
    Write-Host "Node.js was not found."
  }

  if (Get-Command winget -ErrorAction SilentlyContinue) {
    Write-Host "Installing Node.js LTS with winget..."
    winget install OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
    $env:Path += ";$env:ProgramFiles\nodejs;$env:LOCALAPPDATA\Programs\nodejs"
    return
  }

  if (Get-Command choco -ErrorAction SilentlyContinue) {
    Write-Host "Installing Node.js LTS with Chocolatey..."
    choco install nodejs-lts -y
    $env:Path += ";$env:ProgramFiles\nodejs"
    return
  }

  Write-Error "Unable to auto-install Node.js. Install Node.js 18+ and rerun this script."
}

Ensure-Node

Write-Host "Installing dependencies..."
npm install

Write-Host "Building wbox..."
npm run build

Write-Host "Installing wbox globally..."
npm install -g .

Write-Host "Installing Playwright Chromium browser..."
npx playwright install chromium

Write-Host "If keytar cannot load on Windows, wbox will automatically fall back to a local encrypted secrets file."
Write-Host "wbox installation complete."
