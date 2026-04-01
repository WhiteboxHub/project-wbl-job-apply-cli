import type { Command } from "commander";
import { ConfigManager } from "../config/configManager";
import { SecretsManager } from "../config/secrets";
import type { Logger } from "../utils/logger";
import { runTask } from "../utils/spinner";

export function registerUninstallCommand(program: Command, logger: Logger): void {
  program
    .command("uninstall")
    .description("Remove local config and stored secrets.")
    .action(async () => {
      await runUninstallCommand(logger);
    });
}

async function runUninstallCommand(logger: Logger): Promise<void> {
  const configManager = new ConfigManager();
  const secretsManager = new SecretsManager();

  await runTask("Removing stored secrets", async () => {
    await secretsManager.clearAllSecrets();
  }, "Stored secrets removed");

  await runTask("Removing config directory", async () => {
    await configManager.deleteConfigDir();
  }, "Config directory removed");

  logger.success("wbox configuration directory and stored secrets were removed.");
}
