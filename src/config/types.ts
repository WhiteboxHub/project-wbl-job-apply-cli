export type LLMBackend = "gemini" | "anthropic" | "openai-compatible";

export interface QAPair {
  question: string;
  answer: string;
}

export interface LLMConfig {
  backend: LLMBackend;
  model: string;
  /** Base URL for Chat Completions (openai-compatible). Empty uses the client default host. */
  apiBaseUrl: string;
}

export interface AnalyticsConfig {
  baseUrl: string;
  userId: string;
  enabled: boolean;
}

export type StuckHandling = "interactive" | "flag";

export interface AutomationConfig {
  headless: boolean;
  debug: boolean;
  maxJobs: number;
  /**
   * interactive: prompt in the terminal when the model fails or the form cannot reach submit (TTY only).
   * flag: log [STUCK] and fail the current application with no prompts.
   */
  stuckHandling: StuckHandling;
}

export interface JobCliConfig {
  username: string;
  resumePdfPath: string;
  resumeJsonPath: string;
  qaPairs: QAPair[];
  llm: LLMConfig;
  analytics: AnalyticsConfig;
  automation: AutomationConfig;
}

export interface SecretsConfig {
  password?: string;
  llmApiKey?: string;
  /** @deprecated use llmApiKey */
  openaiApiKey?: string;
  /** @deprecated use llmApiKey */
  geminiApiKey?: string;
  analyticsApiToken?: string;
}

export interface CandidateAssets {
  resumeJson: Record<string, unknown>;
  resumePdfPath: string;
}
