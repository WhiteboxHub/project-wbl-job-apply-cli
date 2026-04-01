import chalk from "chalk";

export interface LoggerOptions {
  verbose?: boolean;
}

export class Logger {
  private readonly verboseEnabled: boolean;

  public constructor(options: LoggerOptions = {}) {
    this.verboseEnabled = Boolean(options.verbose);
  }

  public info(message: string): void {
    console.log(chalk.cyan("[INFO]"), message);
  }

  public success(message: string): void {
    console.log(chalk.green("[OK]"), message);
  }

  public warn(message: string): void {
    console.warn(chalk.yellow("[WARN]"), message);
  }

  public error(message: string): void {
    console.error(chalk.red("[ERROR]"), message);
  }

  public verbose(message: string): void {
    if (this.verboseEnabled) {
      console.log(chalk.gray("[VERBOSE]"), message);
    }
  }
}
