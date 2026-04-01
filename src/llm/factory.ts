import { CliError } from "../utils/errors";
import type { SecretsConfig, JobCliConfig } from "../config/types";
import type { LLMProvider } from "./interface";
import { GeminiProvider } from "./geminiProvider";
import { OpenAIProvider } from "./openaiProvider";

export function createLLMProvider(
  config: JobCliConfig,
  secrets: SecretsConfig
): LLMProvider {
  if (config.llm.provider === "openai") {
    if (!secrets.openaiApiKey) {
      throw new CliError("Missing OpenAI API key. Run `jobcli configure`.");
    }

    return new OpenAIProvider(secrets.openaiApiKey, config.llm.openaiModel);
  }

  if (!secrets.geminiApiKey) {
    throw new CliError("Missing Gemini API key. Run `jobcli configure`.");
  }

  return new GeminiProvider(secrets.geminiApiKey, config.llm.geminiModel);
}
