import fs from "node:fs/promises";
import path from "node:path";
import { CliError } from "../utils/errors";
import { exists } from "../utils/fs";
import { getConfigDir, getConfigPath } from "../utils/platform";
import { DEFAULT_LLM_CONFIG, normalizeLlmConfig } from "./llmConfigNormalize";
import type { CandidateAssets, JobCliConfig } from "./types";

export const DEFAULT_CONFIG: JobCliConfig = {
  username: "",
  resumePdfPath: "",
  resumeJsonPath: "",
  qaPairs: [],
  llm: { ...DEFAULT_LLM_CONFIG },
  analytics: {
    baseUrl: "",
    userId: "",
    enabled: false
  },
  automation: {
    headless: true,
    debug: false,
    maxJobs: 10,
    stuckHandling: "interactive"
  }
};

export class ConfigManager {
  public async ensureConfigDir(): Promise<void> {
    await fs.mkdir(getConfigDir(), { recursive: true });
  }

  public async initializeEmptyConfig(): Promise<void> {
    await this.ensureConfigDir();
    const configPath = getConfigPath();
    if (!(await exists(configPath))) {
      await this.saveConfig(DEFAULT_CONFIG);
    }
  }

  public async loadConfig(): Promise<JobCliConfig> {
    const configPath = getConfigPath();
    if (!(await exists(configPath))) {
      throw new CliError(
        "Config not found. Run `wbox install` and `wbox configure` first."
      );
    }

    const raw = await fs.readFile(configPath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<JobCliConfig>;
    return this.validateConfig(parsed);
  }

  public async saveConfig(config: JobCliConfig): Promise<void> {
    await this.ensureConfigDir();
    const configPath = getConfigPath();
    await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf-8");
  }

  public async deleteConfigDir(): Promise<void> {
    await fs.rm(getConfigDir(), { recursive: true, force: true });
  }

  public async loadCandidateAssets(config: JobCliConfig): Promise<CandidateAssets> {
    if (!(await exists(config.resumePdfPath))) {
      throw new CliError(`Resume PDF not found at ${config.resumePdfPath}`);
    }

    if (!(await exists(config.resumeJsonPath))) {
      throw new CliError(`Resume JSON not found at ${config.resumeJsonPath}`);
    }

    const rawResume = await fs.readFile(config.resumeJsonPath, "utf-8");
    const resumeJson = JSON.parse(rawResume) as Record<string, unknown>;

    return {
      resumeJson,
      resumePdfPath: path.resolve(config.resumePdfPath)
    };
  }

  public validateConfig(config: Partial<JobCliConfig>): JobCliConfig {
    const merged: JobCliConfig = {
      ...DEFAULT_CONFIG,
      ...config,
      llm: normalizeLlmConfig({
        ...DEFAULT_CONFIG.llm,
        ...config.llm
      }),
      analytics: {
        ...DEFAULT_CONFIG.analytics,
        ...config.analytics
      },
      automation: {
        ...DEFAULT_CONFIG.automation,
        ...config.automation
      },
      qaPairs: Array.isArray(config.qaPairs) ? config.qaPairs : []
    };

    if (typeof merged.username !== "string") {
      throw new CliError("Invalid config: username must be a string.");
    }

    if (!Array.isArray(merged.qaPairs)) {
      throw new CliError("Invalid config: qaPairs must be an array.");
    }

    for (const pair of merged.qaPairs) {
      if (
        typeof pair !== "object" ||
        pair === null ||
        typeof pair.question !== "string" ||
        typeof pair.answer !== "string"
      ) {
        throw new CliError("Invalid config: every Q&A entry must include question and answer.");
      }
    }

    return merged;
  }
}
