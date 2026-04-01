# jobcli

`jobcli` is a TypeScript CLI that automates job applications on `https://whitebox-learning.com/` using Playwright, local config storage, OpenAI or Gemini for answer generation, and a REST analytics API.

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
jobcli/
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

## Requirements

- Node.js 18.18+
- npm
- A valid Whitebox Learning account
- A `resume.pdf`
- A structured `resume.json`
- OpenAI API key or Gemini API key
- Optional analytics API base URL and bearer token

## Installation

### macOS

1. Install Node.js 18.18 or newer.
2. Open Terminal and move into the project directory.
3. Run the install script:

```bash
chmod +x install.sh
./install.sh
```

4. Confirm the CLI is available:

```bash
jobcli --help
```

What this does:

- Installs npm dependencies
- Builds the TypeScript project
- Installs `jobcli` globally from the local project
- Installs the Playwright Chromium browser
- Prepares the local `~/.jobcli` config directory when you run `jobcli install`

### Windows

1. Install Node.js 18.18 or newer.
2. Open PowerShell and move into the project directory.
3. If script execution is restricted for the current shell, allow it temporarily:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
```

4. Run the Windows install script:

```powershell
.\install.ps1
```

5. Confirm the CLI is available:

```powershell
jobcli --help
```

What this does:

- Installs npm dependencies
- Builds the TypeScript project
- Installs `jobcli` globally from the local project
- Installs the Playwright Chromium browser
- Prepares the local `%USERPROFILE%\.jobcli` config directory when you run `jobcli install`

## First Run

After installation, run the commands below in order:

```bash
jobcli install
jobcli configure
jobcli test --verbose
jobcli apply --verbose
```

Recommended flow:

- `jobcli install` creates the local config directory and installs the Playwright browser dependency used by automation
- `jobcli configure` stores your username, resume paths, reusable Q&A pairs, provider settings, and secrets
- `jobcli test` verifies login, dashboard access, LLM connectivity, and a dry-run application open
- `jobcli apply` runs the full application workflow and posts analytics events when enabled

## CLI Usage

```bash
jobcli --help
jobcli install
jobcli configure
jobcli test --verbose
jobcli apply --verbose
jobcli uninstall
```

## Configuration Flow

`jobcli configure` prompts for:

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
macOS/Linux: ~/.jobcli/config.json
Windows: %USERPROFILE%\.jobcli\config.json
```

Sensitive values are stored with `keytar` and are never logged.

## Local Files

Configuration paths:

- macOS: `~/.jobcli/config.json`
- Windows: `%USERPROFILE%\.jobcli\config.json`

Secrets stored in the OS credential store through `keytar`:

- Whitebox Learning password
- OpenAI API key
- Gemini API key
- Optional analytics bearer token

## Example Config JSON

See [`jobcli.example.config.json`](/Users/sampath/dev/project-wbl-job-apply-cli/jobcli.example.config.json).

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

### `jobcli install`

- Initializes the local config directory
- Creates an empty config file when missing
- Installs the Playwright Chromium browser

### `jobcli test`

- Logs into `https://whitebox-learning.com/login`
- Navigates to `https://whitebox-learning.com/user_dashboard`
- Sends a simple prompt through the configured LLM provider
- Opens one job application form without submitting it

### `jobcli apply`

- Launches Playwright
- Logs in and opens the Whitebox Learning dashboard
- Scrapes job cards and apply controls
- Uploads `resume.pdf` where file inputs exist
- Fills application fields using this priority:
  1. Stored Q&A pairs
  2. `resume.json`
  3. LLM fallback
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

The repo includes a `.gitignore` for local and generated files such as:

- `node_modules/`
- `dist/`
- `.jobcli/`
- Playwright output directories
- local env files and logs

## Notes

- The Whitebox Learning DOM can change over time, so the automation uses fallback selectors and retries, but site updates may still require selector adjustments.
- If analytics are disabled or no base URL is configured, the CLI skips analytics calls cleanly.
- Passwords and API keys are masked during input and never printed in logs.
