import type { Command } from "commander";
import { AnalyticsClient } from "../api/analyticsClient";
import { closeBrowser, launchBrowser, login, openDashboard } from "../automation/browser";
import { dryRunFirstJob } from "../automation/jobApplicator";
import { ConfigManager } from "../config/configManager";
import { SecretsManager } from "../config/secrets";
import { validateConfig } from "../config/validateConfig";
import { createLLMProvider } from "../llm/factory";
import type { Logger } from "../utils/logger";
import { CliError } from "../utils/errors";
import { runTask } from "../utils/spinner";

export function registerTestCommand(program: Command, logger: Logger): void {
  program
    .command("test")
    .description("Verify login, dashboard, language model connectivity, and a dry-run application.")
    .action(async () => {
      await runTestCommand(logger);
    });
}

async function runTestCommand(logger: Logger): Promise<void> {
  const configManager = new ConfigManager();
  const secretsManager = new SecretsManager();
  const config = await configManager.loadConfig();
  const secrets = await secretsManager.loadSecrets();

  await validateConfig(config, secrets, {
    requireCredentials: true,
    requireResume: true,
    requireProviderKey: true
  });

  const llmProvider = createLLMProvider(config, secrets);
  const analyticsClient = new AnalyticsClient(config.analytics, secrets.analyticsApiToken);
  const candidate = await configManager.loadCandidateAssets(config);
  const session = await launchBrowser(config, logger);

  try {
    await runTask("Checking login", async () => {
      await login(session.page, config.username, secrets.password!, logger);
    }, "Login succeeded");

    await runTask("Checking dashboard navigation", async () => {
      await openDashboard(session.page);
    }, "Dashboard loaded successfully");

    const llmResult = await runTask("Checking language model", async () => {
      return llmProvider.generateAnswer("Reply with: connection successful.");
    }, "Language model responded");
    logger.success(`Language model test succeeded: ${llmResult}`);

    const dryRun = await runTask("Opening a dry-run application", async () => {
      return dryRunFirstJob({
        browserContext: session.context,
        config,
        candidate,
        llmProvider,
        analyticsClient,
        logger
      });
    }, "Dry-run application opened");

    if (dryRun.status === "failure") {
      throw new CliError(`Dry run failed: ${dryRun.details}`);
    }

    logger.success(`Dry run succeeded for "${dryRun.jobTitle}".`);
  } finally {
    await closeBrowser(session);
  }
}
