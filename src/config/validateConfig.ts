import fs from "node:fs/promises";
import { exists } from "../utils/fs";
import { CliError } from "../utils/errors";
import type { JobCliConfig, SecretsConfig } from "./types";
import { getResolvedLlmApiKey } from "../utils/llmApiKey";

export interface ValidationOptions {
  requireCredentials?: boolean;
  requireResume?: boolean;
  requireProviderKey?: boolean;
}

export async function validateConfig(
  config: JobCliConfig,
  secrets: SecretsConfig,
  options: ValidationOptions = {}
): Promise<void> {
  if (options.requireCredentials && !config.username.trim()) {
    throw new CliError("Missing username in config. Run `wbox configure`.");
  }

  if (options.requireCredentials && !secrets.password?.trim()) {
    throw new CliError("Missing saved password. Run `wbox configure`.");
  }

  if (options.requireResume) {
    if (!config.resumePdfPath.trim()) {
      throw new CliError("Missing resume PDF path in config. Run `wbox configure`.");
    }
    if (!(await exists(config.resumePdfPath))) {
      throw new CliError(`Resume PDF not found: ${config.resumePdfPath}`);
    }
    if (!config.resumeJsonPath.trim()) {
      throw new CliError("Missing resume JSON path in config. Run `wbox configure`.");
    }
    if (!(await exists(config.resumeJsonPath))) {
      throw new CliError(`Resume JSON not found: ${config.resumeJsonPath}`);
    }

    try {
      const raw = await fs.readFile(config.resumeJsonPath, "utf-8");
      JSON.parse(raw);
    } catch (error) {
      throw new CliError(
        `Resume JSON is invalid at ${config.resumeJsonPath}: ${
          error instanceof Error ? error.message : "Unable to parse JSON."
        }`
      );
    }
  }

  if (options.requireProviderKey && !getResolvedLlmApiKey(secrets)?.trim()) {
    throw new CliError("No API key is saved for the current language model setup.");
  }
}
