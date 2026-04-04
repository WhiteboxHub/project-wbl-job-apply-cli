import type { Command } from "commander";
import { runJobApplyAgent } from "../agent/runJobApplyAgent";
import { closeBrowser, launchBrowser, login, openDashboard } from "../automation/browser";
import { ConfigManager } from "../config/configManager";
import { SecretsManager } from "../config/secrets";
import { validateConfig } from "../config/validateConfig";
import { createLLMProvider } from "../llm/factory";
import type { Logger } from "../utils/logger";
import { runTask } from "../utils/spinner";

function truncateResumeSummary(json: Record<string, unknown>, maxChars: number): string {
  const raw = JSON.stringify(json, null, 2);
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, maxChars)}\n…(truncated)`;
}

export function registerAgentApplyCommand(program: Command, logger: Logger): void {
  program
    .command("agent-apply")
    .description(
      "Experimental: an LLM agent drives the browser from the dashboard to apply (JSON actions)."
    )
    .option("--max-steps <n>", "maximum agent steps", "80")
    .option(
      "--mission <text>",
      "optional extra instructions prepended to the built-in application goal"
    )
    .action(async (opts: { maxSteps?: string; mission?: string }) => {
      await runAgentApplyCommand(logger, opts);
    });
}

async function runAgentApplyCommand(
  logger: Logger,
  opts: { maxSteps?: string; mission?: string }
): Promise<void> {
  const configManager = new ConfigManager();
  const secretsManager = new SecretsManager();
  const config = await configManager.loadConfig();
  const secrets = await secretsManager.loadSecrets();

  await validateConfig(config, secrets, {
    requireCredentials: true,
    requireResume: true,
    requireProviderKey: true
  });

  const maxSteps = Math.max(1, Math.min(500, parseInt(String(opts.maxSteps ?? "80"), 10) || 80));
  const llmProvider = createLLMProvider(config, secrets);
  const candidate = await configManager.loadCandidateAssets(config);
  const resumeSummary = truncateResumeSummary(candidate.resumeJson, 12000);

  const session = await launchBrowser(config, logger);

  try {
    await runTask("Checking login", async () => {
      await login(session.page, config.username, secrets.password!, logger);
    }, "Login succeeded");

    await runTask("Opening dashboard", async () => {
      await openDashboard(session.page);
    }, "Dashboard open");

    const result = await runTask("Agent apply run", async () => {
      return runJobApplyAgent(session.page, llmProvider, logger, {
        maxSteps,
        resumeSummary,
        mission: opts.mission
      });
    }, "Agent run finished");

    if (result.status === "completed") {
      logger.success(`Agent finished: ${result.summary} (${result.steps} steps)`);
    } else {
      logger.warn(`Agent stopped (${result.status}): ${result.summary} (${result.steps} steps)`);
    }
  } finally {
    await closeBrowser(session);
  }
}
