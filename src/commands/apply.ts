import type { Command } from "commander";
import { AnalyticsClient } from "../api/analyticsClient";
import { closeBrowser, launchBrowser, login, openDashboard } from "../automation/browser";
import { applyToJobs } from "../automation/jobApplicator";
import { ConfigManager } from "../config/configManager";
import { SecretsManager } from "../config/secrets";
import { validateConfig } from "../config/validateConfig";
import { createLLMProvider } from "../llm/factory";
import type { Logger } from "../utils/logger";
import { runTask } from "../utils/spinner";

export function registerApplyCommand(program: Command, logger: Logger): void {
  program
    .command("apply")
    .description("Log in, discover jobs, fill applications, submit, and emit analytics.")
    .action(async () => {
      await runApplyCommand(logger);
    });
}

async function runApplyCommand(logger: Logger): Promise<void> {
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
    try {
      await runTask("Checking login", async () => {
        await login(session.page, config.username, secrets.password!, logger);
      }, "Login succeeded");

      const results = await runTask("Applying to available jobs", async () => {
        return applyToJobs({
          browserContext: session.context,
          discoveryPage: session.page,
          config,
          secrets,
          candidate,
          llmProvider,
          analyticsClient,
          logger
        });
      }, "Job application run completed");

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
    } catch (error) {
      const message = error instanceof Error ? error.message : "An unexpected error occurred during the apply command.";
      logger.error(`Fatal error: ${message}`);
      // Don't re-throw, just let the finally block close the browser
    }
  } finally {
    await closeBrowser(session);
  }
}
