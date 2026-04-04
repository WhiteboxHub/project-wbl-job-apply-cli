import { CliError } from "../utils/errors";
import type { SecretsConfig, JobCliConfig } from "../config/types";
import { getResolvedLlmApiKey } from "../utils/llmApiKey";
import type { LLMProvider } from "./interface";
import { AnthropicProvider } from "./anthropicProvider";
import { GeminiProvider } from "./geminiProvider";
import { OpenAICompatibleProvider } from "./openaiCompatibleProvider";

export function createLLMProvider(config: JobCliConfig, secrets: SecretsConfig): LLMProvider {
  const apiKey = getResolvedLlmApiKey(secrets);
  if (!apiKey) {
    throw new CliError("Missing API key. Run `wbox configure`.");
  }

  const { backend, model, apiBaseUrl } = config.llm;

  if (backend === "gemini") {
    return new GeminiProvider(apiKey, model);
  }

  if (backend === "anthropic") {
    return new AnthropicProvider(apiKey, model);
  }

  const base = apiBaseUrl.trim();
  return new OpenAICompatibleProvider(apiKey, model, base || undefined);
}
