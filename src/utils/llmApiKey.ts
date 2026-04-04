import type { SecretsConfig } from "../config/types";

export function getResolvedLlmApiKey(secrets: SecretsConfig): string | undefined {
  const fromPrimary = secrets.llmApiKey?.trim();
  if (fromPrimary) {
    return fromPrimary;
  }
  const legacy = secrets.openaiApiKey?.trim() || secrets.geminiApiKey?.trim();
  return legacy || undefined;
}
