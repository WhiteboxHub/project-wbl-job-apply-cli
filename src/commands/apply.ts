import { AnalyticsClient } from "../api/analyticsClient";
import { closeBrowser, launchBrowser, login, openDashboard } from "../automation/browser";
import { applyToJobs } from "../automation/jobApplicator";
import { ConfigManager } from "../config/configManager";
import { SecretsManager } from "../config/secrets";
import { createLLMProvider } from "../llm/factory";
import type { Logger } from "../utils/logger";
import { CliError } from "../utils/errors";

export async function runApplyCommand(logger: Logger, verbose: boolean): Promise<void> {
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
    await login(session.page, config.username, secrets.password, logger);
    await openDashboard(session.page);
    const results = await applyToJobs({
      page: session.page,
      config,
      candidate,
      llmProvider,
      analyticsClient,
      logger
    });

    const successCount = results.filter((result) => result.status === "success").length;
    const failureCount = results.length - successCount;

    for (const result of results) {
      if (result.status === "success") {
        logger.success(`${result.jobTitle}: ${result.details}`);
      } else {
        logger.error(`${result.jobTitle}: ${result.details}`);
      }
    }

    logger.info(`Completed run. Success: ${successCount}, Failure: ${failureCount}`);
  } finally {
    await closeBrowser(session);
  }
}
