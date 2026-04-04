import type { LLMBackend, LLMConfig } from "./types";

export const DEFAULT_LLM_CONFIG: LLMConfig = {
  backend: "openai-compatible",
  model: "gpt-4o-mini",
  apiBaseUrl: ""
};

export function normalizeLlmConfig(raw: unknown): LLMConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_LLM_CONFIG };
  }

  const o = raw as Record<string, unknown>;

  if (
    o.backend === "gemini" ||
    o.backend === "anthropic" ||
    o.backend === "openai-compatible"
  ) {
    return {
      backend: o.backend as LLMBackend,
      model:
        typeof o.model === "string" && o.model.trim()
          ? o.model.trim()
          : DEFAULT_LLM_CONFIG.model,
      apiBaseUrl: typeof o.apiBaseUrl === "string" ? o.apiBaseUrl.trim() : ""
    };
  }

  if (o.provider === "gemini") {
    const model =
      typeof o.geminiModel === "string" && o.geminiModel.trim()
        ? o.geminiModel.trim()
        : DEFAULT_LLM_CONFIG.model;
    return { backend: "gemini", model, apiBaseUrl: "" };
  }

  if (o.provider === "openai") {
    const model =
      typeof o.openaiModel === "string" && o.openaiModel.trim()
        ? o.openaiModel.trim()
        : DEFAULT_LLM_CONFIG.model;
    return { backend: "openai-compatible", model, apiBaseUrl: "" };
  }

  return { ...DEFAULT_LLM_CONFIG };
}
