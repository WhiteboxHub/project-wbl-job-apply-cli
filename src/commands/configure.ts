import inquirer from "inquirer";
import path from "node:path";
import type { Command } from "commander";
import { ConfigManager, DEFAULT_CONFIG } from "../config/configManager";
import { SecretsManager } from "../config/secrets";
import type { JobCliConfig, LLMBackend, QAPair, SecretsConfig } from "../config/types";
import { validateConfig } from "../config/validateConfig";
import { exists } from "../utils/fs";
import {
  resolveLlmRoutingFromKey,
  resolveLlmRoutingWithProbe
} from "../utils/inferLlmSetup";
import { getResolvedLlmApiKey } from "../utils/llmApiKey";
import type { Logger } from "../utils/logger";

export function registerConfigureCommand(program: Command, logger: Logger): void {
  program
    .command("configure")
    .description("Interactively configure credentials, resume data, and language model settings.")
    .action(async () => {
      await runConfigureCommand(logger);
    });
}

async function runConfigureCommand(logger: Logger): Promise<void> {
  const configManager = new ConfigManager();
  const secretsManager = new SecretsManager();

  await configManager.initializeEmptyConfig();
  const currentConfig = await configManager.loadConfig().catch(() => DEFAULT_CONFIG);

  const credentials = await inquirer.prompt([
    {
      type: "input",
      name: "username",
      message: "Whitebox Learning username:",
      default: currentConfig.username,
      validate: (value: string) => (value.trim() ? true : "Username is required.")
    },
    {
      type: "password",
      name: "password",
      message: "Whitebox Learning password:",
      mask: "*",
      validate: (value: string) => (value.trim() ? true : "Password is required.")
    }
  ]);

  const resume = await inquirer.prompt([
    {
      type: "input",
      name: "resumePdfPath",
      message: "Path to resume.pdf:",
      default: currentConfig.resumePdfPath,
      filter: (value: string) => path.resolve(value.trim()),
      validate: async (value: string) =>
        (await exists(value)) ? true : "Resume PDF file does not exist."
    },
    {
      type: "input",
      name: "resumeJsonPath",
      message: "Path to resume.json:",
      default: currentConfig.resumeJsonPath,
      filter: (value: string) => path.resolve(value.trim()),
      validate: async (value: string) =>
        (await exists(value)) ? true : "Resume JSON file does not exist."
    }
  ]);

  const qaPairs = await collectQaPairs(currentConfig.qaPairs);

  const { llmApiKey } = await inquirer.prompt([
    {
      type: "password",
      name: "llmApiKey",
      message: "API key (leave blank to keep the current key):",
      mask: "*"
    }
  ]);

  const trimmedLlmKey = llmApiKey?.trim() ?? "";

  const existingSecrets = await secretsManager.loadSecrets();
  const resolvedKey = trimmedLlmKey || getResolvedLlmApiKey(existingSecrets) || "";

  let backend: LLMBackend;
  let apiBaseUrl: string;

  if (trimmedLlmKey) {
    const prelim = resolveLlmRoutingFromKey(trimmedLlmKey, "");
    const willProbeSkHosts =
      prelim.backend === "openai-compatible" &&
      !prelim.apiBaseUrl &&
      /^sk-/i.test(trimmedLlmKey.trim());
    if (willProbeSkHosts) {
      logger.info("Checking your API key against common OpenAI-compatible providers…");
    }
    const routing = await resolveLlmRoutingWithProbe(trimmedLlmKey, "");
    backend = routing.backend;
    apiBaseUrl = routing.apiBaseUrl;
    if (willProbeSkHosts && routing.apiBaseUrl) {
      logger.info(`Matched host for your key: ${routing.apiBaseUrl}`);
    } else if (willProbeSkHosts && !routing.apiBaseUrl) {
      logger.info("Using the default OpenAI-compatible API host.");
    }
  } else {
    backend = currentConfig.llm.backend;
    apiBaseUrl = currentConfig.llm.apiBaseUrl;
  }

  const { llmModel } = await inquirer.prompt([
    {
      type: "input",
      name: "llmModel",
      message: "Model name:",
      default: currentConfig.llm.model
    }
  ]);

  const model = llmModel.trim() || DEFAULT_CONFIG.llm.model;

  const analyticsToggle = await inquirer.prompt([
    {
      type: "confirm",
      name: "enabled",
      message: "Enable analytics API integration?",
      default: currentConfig.analytics.enabled
    }
  ]);

  const analyticsAnswers = analyticsToggle.enabled
    ? await inquirer.prompt([
        {
          type: "input",
          name: "baseUrl",
          message: "Analytics API base URL:",
          default: currentConfig.analytics.baseUrl
        },
        {
          type: "input",
          name: "userId",
          message: "Analytics userId:",
          default: currentConfig.analytics.userId || credentials.username
        },
        {
          type: "password",
          name: "analyticsApiToken",
          message: "Analytics API token (optional):",
          mask: "*"
        }
      ])
    : {
        baseUrl: "",
        userId: credentials.username,
        analyticsApiToken: ""
      };

  const automationAnswers = await inquirer.prompt([
    {
      type: "confirm",
      name: "headless",
      message: "Run browser in headless mode?",
      default: currentConfig.automation.headless
    },
    {
      type: "confirm",
      name: "debug",
      message: "Enable automation debug mode?",
      default: currentConfig.automation.debug
    },
    {
      type: "number",
      name: "maxJobs",
      message: "Maximum jobs to apply to per run:",
      default: currentConfig.automation.maxJobs,
      validate: (value: number) =>
        Number.isInteger(value) && value > 0 ? true : "Enter a positive integer."
    },
    {
      type: "list",
      name: "stuckHandling",
      message: "If automation gets stuck or the model fails on a field:",
      default: currentConfig.automation.stuckHandling,
      choices: [
        { name: "Pause and ask me in this terminal", value: "interactive" },
        { name: "Stop with a [STUCK] message (no questions)", value: "flag" }
      ]
    }
  ]);

  const config: JobCliConfig = {
    username: credentials.username.trim(),
    resumePdfPath: resume.resumePdfPath,
    resumeJsonPath: resume.resumeJsonPath,
    qaPairs,
    llm: {
      backend,
      model,
      apiBaseUrl
    },
    analytics: {
      enabled: Boolean(analyticsToggle.enabled),
      baseUrl: analyticsAnswers.baseUrl?.trim() ?? "",
      userId: analyticsAnswers.userId?.trim() || credentials.username.trim()
    },
    automation: {
      headless: Boolean(automationAnswers.headless),
      debug: Boolean(automationAnswers.debug),
      maxJobs: automationAnswers.maxJobs,
      stuckHandling: automationAnswers.stuckHandling
    }
  };

  const secrets: SecretsConfig = {
    password: credentials.password,
    llmApiKey: resolvedKey || undefined,
    analyticsApiToken: analyticsToggle.enabled
      ? analyticsAnswers.analyticsApiToken?.trim() || undefined
      : undefined
  };

  await validateConfig(config, secrets, {
    requireCredentials: true,
    requireResume: true,
    requireProviderKey: true
  });

  await configManager.saveConfig(config);
  await secretsManager.setSecret("password", credentials.password);

  if (trimmedLlmKey) {
    await secretsManager.setSecret("llmApiKey", trimmedLlmKey);
    await secretsManager.deleteSecret("openaiApiKey");
    await secretsManager.deleteSecret("geminiApiKey");
  }

  if (secrets.analyticsApiToken) {
    await secretsManager.setSecret("analyticsApiToken", secrets.analyticsApiToken);
  }

  logger.success("Configuration saved successfully.");
}

async function collectQaPairs(existingPairs: QAPair[]): Promise<QAPair[]> {
  const qaPairs = [...existingPairs];

  while (true) {
    const { shouldAdd } = await inquirer.prompt([
      {
        type: "confirm",
        name: "shouldAdd",
        message: qaPairs.length === 0
          ? "Add a job application Q&A pair?"
          : "Add another Q&A pair?",
        default: qaPairs.length === 0
      }
    ]);

    if (!shouldAdd) {
      break;
    }

    const qa = await inquirer.prompt([
      {
        type: "input",
        name: "question",
        message: "Question:",
        validate: (value: string) => (value.trim() ? true : "Question is required.")
      },
      {
        type: "input",
        name: "answer",
        message: "Answer:",
        validate: (value: string) => (value.trim() ? true : "Answer is required.")
      }
    ]);

    qaPairs.push({
      question: qa.question.trim(),
      answer: qa.answer.trim()
    });
  }

  return qaPairs;
}
