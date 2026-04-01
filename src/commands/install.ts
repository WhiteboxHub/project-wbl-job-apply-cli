import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Command } from "commander";
import { ConfigManager } from "../config/configManager";
import type { Logger } from "../utils/logger";
import { runTask } from "../utils/spinner";

const execFileAsync = promisify(execFile);

export function registerInstallCommand(program: Command, logger: Logger): void {
  program
    .command("install")
    .description("Install browser dependencies and initialize local configuration.")
    .action(async () => {
      await runInstallCommand(logger);
    });
}

async function runInstallCommand(logger: Logger): Promise<void> {
  const configManager = new ConfigManager();

  await runTask("Initializing config directory", async () => {
    await configManager.initializeEmptyConfig();
  }, "Config directory initialized");

  await runTask("Installing Playwright Chromium browser", async () => {
    await execFileAsync(process.platform === "win32" ? "npx.cmd" : "npx", [
      "playwright",
      "install",
      "chromium"
    ]);
  }, "Playwright Chromium browser is installed");

  logger.success("wbox install completed.");
}
