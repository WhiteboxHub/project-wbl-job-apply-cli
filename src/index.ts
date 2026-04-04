#!/usr/bin/env node
import chalk from "chalk";
import { Command } from "commander";
import {
  registerAgentApplyCommand,
  registerApplyCommand,
  registerConfigureCommand,
  registerInstallCommand,
  registerTestCommand,
  registerUninstallCommand
} from "./commands";
import { closeAllBrowserSessions } from "./automation/browserRegistry";
import { Logger } from "./utils/logger";

const program = new Command();

program
  .name("wbox")
  .description("Automate Whitebox Learning job application workflows.")
  .version("1.0.0")
  .addHelpCommand("help", "display help for command")
  .option("-v, --verbose", "enable verbose logs", false)
  .showHelpAfterError("(add --help for additional usage information)");

const preflightLogger = new Logger({
  verbose: process.argv.includes("--verbose") || process.argv.includes("-v")
});

registerInstallCommand(program, preflightLogger);
registerConfigureCommand(program, preflightLogger);
registerTestCommand(program, preflightLogger);
registerApplyCommand(program, preflightLogger);
registerAgentApplyCommand(program, preflightLogger);
registerUninstallCommand(program, preflightLogger);

registerGlobalErrorBoundary();

void program.parseAsync(process.argv).catch(async (error: unknown) => {
  await handleFatalError(error);
});

function registerGlobalErrorBoundary(): void {
  process.on("unhandledRejection", async (error) => {
    await handleFatalError(error);
  });

  process.on("uncaughtException", async (error) => {
    await handleFatalError(error);
  });
}

async function handleFatalError(error: unknown): Promise<never> {
  const message = error instanceof Error ? error.message : "Unknown CLI error.";
  await closeAllBrowserSessions();
  console.error(chalk.red(`wbox failed: ${message}`));
  process.exit(1);
}
