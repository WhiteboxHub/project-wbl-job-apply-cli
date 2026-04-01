#!/usr/bin/env node
import { Command } from "commander";
import { runApplyCommand } from "./commands/apply";
import { runConfigureCommand } from "./commands/configure";
import { runInstallCommand } from "./commands/install";
import { runTestCommand } from "./commands/test";
import { runUninstallCommand } from "./commands/uninstall";
import { createSpinner } from "./utils/spinner";
import { Logger } from "./utils/logger";

const program = new Command();

program
  .name("jobcli")
  .description("Automate Whitebox Learning job application workflows.")
  .version("1.0.0")
  .addHelpCommand("help", "display help for command")
  .option("-v, --verbose", "enable verbose logs", false);

program
  .command("install")
  .description("Install browser dependencies and initialize local configuration.")
  .action(async () => {
    await withCommand("Installing jobcli", async (logger) => runInstallCommand(logger));
  });

program
  .command("configure")
  .description("Interactively configure credentials, resume data, and provider settings.")
  .action(async () => {
    await runInteractiveCommand(async (logger) => runConfigureCommand(logger));
  });

program
  .command("test")
  .description("Verify login, dashboard, LLM connectivity, and a dry-run application.")
  .action(async () => {
    await withCommand("Running jobcli tests", async (logger, verbose) =>
      runTestCommand(logger, verbose)
    );
  });

program
  .command("apply")
  .description("Log in, discover jobs, fill applications, submit, and emit analytics.")
  .action(async () => {
    await withCommand("Running automated applications", async (logger, verbose) =>
      runApplyCommand(logger, verbose)
    );
  });

program
  .command("uninstall")
  .description("Remove local config and stored secrets.")
  .action(async () => {
    await withCommand("Uninstalling jobcli", async (logger) => runUninstallCommand(logger));
  });

program.showHelpAfterError("(add --help for additional usage information)");
program.parseAsync(process.argv).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown CLI error.";
  console.error(message);
  process.exitCode = 1;
});

async function withCommand(
  spinnerText: string,
  action: (logger: Logger, verbose: boolean) => Promise<void>
): Promise<void> {
  const options = program.opts<{ verbose: boolean }>();
  const logger = new Logger({ verbose: options.verbose });
  const spinner = createSpinner(spinnerText);

  try {
    await action(logger, options.verbose);
    spinner.succeed("Command completed successfully.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown command failure.";
    spinner.fail(message);
    process.exitCode = 1;
  }
}

async function runInteractiveCommand(
  action: (logger: Logger, verbose: boolean) => Promise<void>
): Promise<void> {
  const options = program.opts<{ verbose: boolean }>();
  const logger = new Logger({ verbose: options.verbose });

  try {
    await action(logger, options.verbose);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown command failure.";
    logger.error(message);
    process.exitCode = 1;
  }
}
