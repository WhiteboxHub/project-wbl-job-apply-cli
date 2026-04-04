import type { LLMBackend } from "../config/types";

export interface ResolvedLlmRouting {
  backend: LLMBackend;
  /** Set when backend is openai-compatible; empty means SDK default host. */
  apiBaseUrl: string;
}

/** OpenAI-compatible roots we can auto-detect via GET /v1/models + Bearer key. */
const OPENAI_COMPATIBLE_PROBE_BASES = [
  "https://api.openai.com/v1",
  "https://api.deepseek.com/v1",
  "https://api.mistral.ai/v1",
  "https://api.together.xyz/v1",
  "https://api.fireworks.ai/inference/v1"
] as const;

const PROBE_TIMEOUT_MS = 6500;

/**
 * Fast rules from key shape (and optional base URL, e.g. from saved config). No network.
 */
export function resolveLlmRoutingFromKey(apiKey: string, apiBaseUrl: string): ResolvedLlmRouting {
  const base = apiBaseUrl.trim();
  if (base) {
    return { backend: "openai-compatible", apiBaseUrl: stripTrailingSlash(base) };
  }

  const k = apiKey.trim();
  if (k.startsWith("AIza")) {
    return { backend: "gemini", apiBaseUrl: "" };
  }
  if (k.startsWith("sk-ant-")) {
    return { backend: "anthropic", apiBaseUrl: "" };
  }
  if (k.startsWith("gsk_")) {
    return { backend: "openai-compatible", apiBaseUrl: "https://api.groq.com/openai/v1" };
  }
  if (k.startsWith("sk-or-")) {
    return { backend: "openai-compatible", apiBaseUrl: "https://openrouter.ai/api/v1" };
  }
  if (k.startsWith("xai-")) {
    return { backend: "openai-compatible", apiBaseUrl: "https://api.x.ai/v1" };
  }

  return { backend: "openai-compatible", apiBaseUrl: "" };
}

/**
 * Same as {@link resolveLlmRoutingFromKey}, then — if still on default OpenAI-compatible host —
 * tries known cloud `/v1/models` endpoints so a generic `sk-…` key can land on the right API.
 * Pass a non-empty `apiBaseUrl` only when reusing a saved host (not used by interactive configure).
 */
export async function resolveLlmRoutingWithProbe(
  apiKey: string,
  apiBaseUrl: string
): Promise<ResolvedLlmRouting> {
  const trimmedBase = apiBaseUrl.trim();
  if (trimmedBase) {
    return resolveLlmRoutingFromKey(apiKey, apiBaseUrl);
  }

  const sync = resolveLlmRoutingFromKey(apiKey, "");
  if (sync.backend !== "openai-compatible" || sync.apiBaseUrl !== "") {
    return sync;
  }

  const k = apiKey.trim();
  if (!k || !/^sk-/i.test(k)) {
    return sync;
  }

  const probed = await probeOpenAICompatibleBaseUrl(k);
  if (probed) {
    return { backend: "openai-compatible", apiBaseUrl: stripTrailingSlash(probed) };
  }

  return sync;
}

async function probeOpenAICompatibleBaseUrl(apiKey: string): Promise<string | undefined> {
  for (const base of OPENAI_COMPATIBLE_PROBE_BASES) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
      const res = await fetch(`${base}/models`, {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: controller.signal
      });
      if (res.ok) {
        return base;
      }
    } catch {
      // Abort, DNS, TLS, etc.
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
  return undefined;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}
