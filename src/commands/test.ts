import { AnalyticsClient } from "../api/analyticsClient";
import { closeBrowser, launchBrowser, login, openDashboard } from "../automation/browser";
import { dryRunFirstJob } from "../automation/jobApplicator";
import { ConfigManager } from "../config/configManager";
import { SecretsManager } from "../config/secrets";
import { createLLMProvider } from "../llm/factory";
import type { Logger } from "../utils/logger";
import { CliError } from "../utils/errors";

export async function runTestCommand(logger: Logger, verbose: boolean): Promise<void> {
  const configManager = new ConfigManager();
  const secretsManager = new SecretsManager();
  const config = await configManager.loadConfig();
  const secrets = await secretsManager.loadSecrets();

  if (!secrets.password) {
    throw new CliError("Missing saved password. Run `jobcli configure`.");
  }

  const llmProvider = createLLMProvider(config, secrets);
  const analyticsClient = new AnalyticsClient(config.analytics, secrets.analyticsApiToken);
  const candidate = await configManager.loadCandidateAssets(config);

  const session = await launchBrowser(config, verbose);
  try {
    logger.info("Testing login flow...");
    await login(session.page, config.username, secrets.password, logger);
    logger.success("Login succeeded.");

    logger.info("Testing dashboard navigation...");
    await openDashboard(session.page);
    logger.success("Dashboard loaded successfully.");

    logger.info("Testing LLM provider...");
    const llmResult = await llmProvider.generateAnswer("Reply with: LLM connection successful.");
    logger.success(`LLM test succeeded: ${llmResult}`);

    logger.info("Testing dry run on first job...");
    const dryRun = await dryRunFirstJob({
      page: session.page,
      config,
      candidate,
      llmProvider,
      analyticsClient,
      logger
    });

    if (dryRun.status === "failure") {
      throw new CliError(`Dry run failed: ${dryRun.details}`);
    }

    logger.success(`Dry run succeeded for "${dryRun.jobTitle}".`);
  } finally {
    await closeBrowser(session);
  }
}
