import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ConfigManager } from "../config/configManager";
import type { Logger } from "../utils/logger";

const execFileAsync = promisify(execFile);

export async function runInstallCommand(logger: Logger): Promise<void> {
  const configManager = new ConfigManager();
  await configManager.initializeEmptyConfig();
  logger.success("Config directory initialized.");

  logger.info("Installing Playwright Chromium browser...");
  await execFileAsync(process.platform === "win32" ? "npx.cmd" : "npx", [
    "playwright",
    "install",
    "chromium"
  ]);
  logger.success("Playwright Chromium browser is installed.");
}
