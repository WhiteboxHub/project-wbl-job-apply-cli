# wbox

`wbox` is a TypeScript CLI for job workflows on [Whitebox Learning](https://whitebox-learning.com/): **scripted apply** with Playwright, **optional LLM agent apply**, local config, encrypted secrets, and pluggable language models (OpenAI-compatible APIs, Google Gemini, Anthropic).

## Recent updates

- **Language model setup**
  - Single **API key** in `wbox configure` (stored as `llmApiKey`; legacy `openaiApiKey` / `geminiApiKey` are still read until you save again).
  - **No API URL prompt** in configure. Host selection is automatic: key-shape routing (e.g. Groq, OpenRouter, xAI, Gemini, Anthropic) plus an optional **network probe** (`GET /v1/models`) for generic `sk-…` keys to pick among common OpenAI-compatible clouds (OpenAI, DeepSeek, Mistral, Together, Fireworks). Result is saved in `llm.apiBaseUrl` in config.
  - Config shape is `llm.backend` (`openai-compatible` | `gemini` | `anthropic`), `llm.model`, and `llm.apiBaseUrl`. Older configs with `provider` / `openaiModel` / `geminiModel` are migrated on load.
  - **Custom base URL** (e.g. Ollama): edit `~/.wbox/config.json` and set `llm.apiBaseUrl` manually (e.g. `http://127.0.0.1:11434/v1`).

- **Stuck handling (`automation.stuckHandling`)**
  - **`interactive`** (default): if stdin is a TTY, the CLI can prompt you when the model fails on a field or when the scripted form flow cannot reach Submit (one extra pass after you fix the browser).
  - **`flag`**: no prompts; logs `[STUCK]` and fails the current application. Non-TTY runs behave like `flag`.

- **`wbox agent-apply` (experimental)**
  - LLM-driven loop: each turn the model receives a **page snapshot** (text excerpt, Apply hints, numbered interactive elements) and returns **JSON** actions (`click`, `fill`, `select`, `scroll_down`, `done`, `abort`). The CLI executes them until `done`, `abort`, or max steps.
  - **Guards** reduce bogus early `done` (minimum steps, summary length, must have clicked/filled if still on the dashboard).
  - Use a model that reliably returns **raw JSON**. Does not yet switch to **new tabs** opened by Apply; prefer same-tab flows or extend with popup handling later.

- **`wbox apply`**
  - Unchanged in purpose: deterministic scraper + form filling + LLM for answers; respects `maxJobs` from config (default 10 until you change it in configure).

- **Verbose logging**
  - `wbox apply --verbose` (or `-v`) attaches Playwright **request/response** and **browser console** listeners — that is CLI debug output, not the website “being in debug mode.”

## Features

- Cross-platform CLI (macOS / Windows)
- Playwright automation with selector fallbacks and retries
- Interactive `wbox configure` (`commander` + `inquirer`)
- JSON config + `keytar` secrets (encrypted file fallback)
- LLM: **OpenAI-compatible** (Chat Completions), **Gemini**, **Anthropic**
- Optional **analytics** POST for application events
- Spinners, colored logs, `--verbose`, automation **debug** (headed + slowMo)

## Project structure

```text
wbox/
  src/
    commands/
    automation/
    agent/          # experimental agent-apply loop
    llm/
    config/
    api/
    utils/
    index.ts
  package.json
  tsconfig.json
  install.sh
  install.ps1
  wbox.example.config.json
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

Install scripts expect Node.js 18+, install dependencies, build the CLI, link `wbox` globally when appropriate, and run `playwright install chromium`.

## First run

```bash
wbox install && wbox configure
wbox test
wbox apply
```

Add `--verbose` only when you want noisy network/browser logs.

## CLI usage

```bash
wbox --help
wbox install
wbox configure
wbox test
wbox test --verbose
wbox apply
wbox apply --verbose
wbox agent-apply              # experimental LLM agent
wbox agent-apply --max-steps 100 --mission "Extra instructions…"
wbox uninstall
```

## Configuration (`wbox configure`)

Prompts include:

- Whitebox Learning username and password
- Resume PDF and JSON paths
- Optional Q&A pairs (exact matches skip the LLM for those questions)
- **API key** (leave blank to keep the current saved key)
- Model name
- Analytics toggle and settings
- Headless / debug / **max jobs per run** / **stuck handling** (interactive vs flag)

Non-secrets live in:

- **macOS/Linux:** `~/.wbox/config.json`
- **Windows:** `%USERPROFILE%\.wbox\config.json`

Secrets (`keytar` or encrypted fallback):

- Whitebox password
- **`llmApiKey`** (plus legacy OpenAI/Gemini key slots if present)
- Optional analytics token

## Example config

See [`wbox.example.config.json`](./wbox.example.config.json).

```json
{
  "username": "candidate@example.com",
  "resumePdfPath": "/Users/example/Documents/resume.pdf",
  "resumeJsonPath": "/Users/example/Documents/resume.json",
  "qaPairs": [],
  "llm": {
    "backend": "openai-compatible",
    "model": "gpt-4o-mini",
    "apiBaseUrl": ""
  },
  "analytics": {
    "baseUrl": "",
    "userId": "",
    "enabled": false
  },
  "automation": {
    "headless": true,
    "debug": false,
    "maxJobs": 10,
    "stuckHandling": "interactive"
  }
}
```

`maxJobs` is the cap per `wbox apply` run (default 10 until you change it in configure).

## How commands work

### `wbox install`

- Ensures config directory exists and seeds `config.json` if missing
- Installs Playwright Chromium

### `wbox test`

- Logs in, opens the dashboard, pings the configured LLM, dry-runs opening an application UI (no scripted submit)

### `wbox apply`

- Scripted pipeline: discover jobs (up to `maxJobs`), open listings, fill fields from Q&A + resume + LLM, handle consent-style checkboxes by label heuristics, submit when found
- Emits analytics when enabled

### `wbox agent-apply`

- After login + dashboard, an **agent loop** plans JSON steps from live page snapshots; **experimental** and model-dependent

### `wbox uninstall`

- Clears local config directory and stored secrets

## Development

```bash
npm install
npm run build
node dist/index.js --help
```

## Git ignore (typical)

- `node_modules/`, `dist/`, local `.wbox/` in repo clones, Playwright artifacts, env files

## Notes

- Whitebox Learning and external ATS pages change over time; selectors may need updates.
- With analytics disabled or empty `baseUrl`, analytics calls are skipped.
- Passwords and API keys are masked in logs; `--verbose` still logs **URLs** of network requests (sensitive query params may appear — use with care).
- **Legal:** automated consent checkboxes do not read full terms; you remain responsible for what gets submitted.
