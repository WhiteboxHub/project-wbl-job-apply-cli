import winston from "winston";
import { maskSensitiveString } from "./mask";

export interface LoggerOptions {
  verbose?: boolean;
}

export class Logger {
  private readonly logger: winston.Logger;
  private readonly verboseEnabled: boolean;

  public constructor(options: LoggerOptions = {}) {
    this.verboseEnabled = Boolean(options.verbose);
    this.logger = winston.createLogger({
      level: this.verboseEnabled ? "debug" : "info",
      format: winston.format.combine(
        winston.format.timestamp({ format: "HH:mm:ss" }),
        winston.format.printf(({ level, message, timestamp }) => {
          const upper = level.toUpperCase();
          return `${timestamp} [${upper}] ${maskSensitiveString(String(message))}`;
        })
      ),
      transports: [
        new winston.transports.Console({
          stderrLevels: ["error", "warn"]
        })
      ]
    });
  }

  public isVerbose(): boolean {
    return this.verboseEnabled;
  }

  public info(message: string): void {
    this.logger.info(message);
  }

  public success(message: string): void {
    this.logger.info(message);
  }

  public warn(message: string): void {
    this.logger.warn(message);
  }

  public error(message: string): void {
    this.logger.error(message);
  }

  public verbose(message: string): void {
    if (this.verboseEnabled) {
      this.logger.debug(message);
    }
  }
}
