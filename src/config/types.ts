export type LLMProviderType = "openai" | "gemini";

export interface QAPair {
  question: string;
  answer: string;
}

export interface LLMConfig {
  provider: LLMProviderType;
  openaiModel: string;
  geminiModel: string;
}

export interface AnalyticsConfig {
  baseUrl: string;
  userId: string;
  enabled: boolean;
}

export interface AutomationConfig {
  headless: boolean;
  debug: boolean;
  maxJobs: number;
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
  openaiApiKey?: string;
  geminiApiKey?: string;
  analyticsApiToken?: string;
  linkedInEmail?: string;
  linkedInPassword?: string;
}

export interface CandidateAssets {
  resumeJson: Record<string, unknown>;
  resumePdfPath: string;
}
