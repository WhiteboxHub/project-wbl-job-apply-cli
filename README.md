# wbox

`wbox` is a TypeScript CLI that automates job applications on `https://whitebox-learning.com/` using Playwright, local config storage, OpenAI or Gemini for answer generation, and a REST analytics API.

## Features

- Cross-platform CLI for macOS and Windows
- Browser automation with Playwright and robust selector fallbacks
- Interactive setup with `commander` and `inquirer`
- Local JSON config plus `keytar` secret storage
- Pluggable LLM layer with OpenAI and Gemini providers
- Analytics POST integration for application events
- Colored logs, spinner UX, retries, debug mode, and verbose logging

## Project Structure

```text
wbox/
  src/
    commands/
    automation/
    llm/
    config/
    api/
    utils/
    index.ts
  package.json
  tsconfig.json
  install.sh
  install.ps1
  README.md
```

## Installation

### macOS

```bash
curl -fsSL https://raw.githubusercontent.com/WhiteboxHub/project-wbl-job-apply-cli/main/install.sh -o install.sh && chmod +x install.sh
./install.sh
```

### Windows

```powershell
curl.exe -fsSL https://raw.githubusercontent.com/WhiteboxHub/project-wbl-job-apply-cli/main/install.ps1 -o install.ps1
Set-ExecutionPolicy -Scope Process Bypass -ExecutionPolicy Bypass; .\install.ps1
```

The install scripts check for Node.js 18+, try to install it automatically with `brew`, `winget`, or `choco` when available, install dependencies, build the CLI, install `wbox` globally, and run `playwright install chromium`.

## First Run

```bash
wbox install && wbox configure
wbox test --verbose && wbox apply --verbose
```

## CLI Usage

```bash
wbox --help
wbox install
wbox configure
wbox test --verbose
wbox apply --verbose
wbox uninstall
```

## Configuration Flow

`wbox configure` prompts for:

- Whitebox Learning username
- Whitebox Learning password
- Resume PDF path
- Resume JSON path
- Multiple reusable Q&A pairs
- Preferred LLM provider and model names
- OpenAI API key
- Gemini API key
- Analytics API settings
- Browser headless/debug preferences

Non-sensitive values are stored in:

```text
macOS/Linux: ~/.wbox/config.json
Windows: %USERPROFILE%\.wbox\config.json
```

Sensitive values are stored with `keytar` when available and otherwise in an encrypted local fallback file.

## Local Files

Configuration paths:

- macOS: `~/.wbox/config.json`
- Windows: `%USERPROFILE%\.wbox\config.json`

Secrets stored in the OS credential store through `keytar`, or in the encrypted fallback file if `keytar` is unavailable:

- Whitebox Learning password
- OpenAI API key
- Gemini API key
- Optional analytics bearer token

## Example Config JSON

See [`wbox.example.config.json`](/Users/sampath/dev/project-wbl-job-apply-cli/wbox.example.config.json).

```json
{
  "username": "candidate@example.com",
  "resumePdfPath": "/Users/example/Documents/resume.pdf",
  "resumeJsonPath": "/Users/example/Documents/resume.json",
  "qaPairs": [
    {
      "question": "Are you authorized to work in the United States?",
      "answer": "Yes, I am authorized to work in the United States."
    }
  ],
  "llm": {
    "provider": "openai",
    "openaiModel": "gpt-5-mini",
    "geminiModel": "gemini-1.5-flash"
  },
  "analytics": {
    "baseUrl": "https://api.example.com",
    "userId": "candidate@example.com",
    "enabled": true
  },
  "automation": {
    "headless": true,
    "debug": false,
    "maxJobs": 10
  }
}
```

## How It Works

### `wbox install`

- Initializes the local config directory
- Creates an empty config file when missing
- Installs the Playwright Chromium browser

### `wbox test`

- Logs into `https://whitebox-learning.com/login`
- Navigates to `https://whitebox-learning.com/user_dashboard`
- Sends a simple prompt through the configured LLM provider
- Opens one job application form without submitting it

### `wbox apply`

- Launches Playwright
- Logs in and opens the Whitebox Learning dashboard
- Scrapes job cards and apply controls
- Uploads `resume.pdf` where file inputs exist
- Fills application fields using grounded Q&A, resume context, and LLM fallback
- Submits the form
- Sends analytics events to:

```http
POST /analytics/job-application
Content-Type: application/json

{
  "userId": "candidate@example.com",
  "jobTitle": "Software Engineer",
  "status": "success",
  "timestamp": "2026-03-31T20:00:00.000Z"
}
```

## Development

```bash
npm install
npm run build
npm run dev -- --help
```

## Git Ignore

- `node_modules/`
- `dist/`
- `.wbox/`
- Playwright output directories
- local env files and logs

## Notes

- The Whitebox Learning DOM can change over time, so the automation uses fallback selectors and retries, but site updates may still require selector adjustments.
- If analytics are disabled or no base URL is configured, the CLI skips analytics calls cleanly.
- Passwords and API keys are masked during input and never printed in logs.

- The Whitebox Learning DOM can change over time, so the automation uses fallback selectors and retries, but site updates may still require selector adjustments.
- If analytics are disabled or no base URL is configured, the CLI skips analytics calls cleanly.
- Passwords and API keys are masked during input and never printed in logs.
