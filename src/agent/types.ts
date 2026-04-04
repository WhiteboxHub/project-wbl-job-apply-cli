export type AgentActionKind = "click" | "fill" | "select" | "scroll_down" | "done" | "abort";

export interface AgentModelStep {
  thought: string;
  action: AgentActionKind;
  /** Index into the provided interactables list (0-based). */
  index: number | null;
  /** For fill: text. For select: option label text. */
  value: string | null;
  /** For done / abort. */
  summary: string | null;
}

export interface AgentRunOptions {
  maxSteps: number;
  resumeSummary: string;
  /** Extra mission text prepended to the default goal. */
  mission?: string;
}
