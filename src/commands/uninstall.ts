import { ConfigManager } from "../config/configManager";
import { SecretsManager } from "../config/secrets";
import type { Logger } from "../utils/logger";

export async function runUninstallCommand(logger: Logger): Promise<void> {
  const configManager = new ConfigManager();
  const secretsManager = new SecretsManager();

  await secretsManager.clearAllSecrets();
  await configManager.deleteConfigDir();

  logger.success("jobcli configuration directory and stored secrets were removed.");
}
