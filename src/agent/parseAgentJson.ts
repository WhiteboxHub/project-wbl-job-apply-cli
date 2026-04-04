import type { AgentActionKind, AgentModelStep } from "./types";

const ACTIONS: AgentActionKind[] = [
  "click",
  "fill",
  "select",
  "scroll_down",
  "done",
  "abort"
];

export function parseAgentModelStep(raw: string): AgentModelStep {
  const text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const inner = (fenced ? fenced[1] : text).trim();
  const start = inner.indexOf("{");
  const end = inner.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Model did not return a JSON object.");
  }

  const parsed = JSON.parse(inner.slice(start, end + 1)) as Record<string, unknown>;
  const action = String(parsed.action ?? "").toLowerCase() as AgentActionKind;
  if (!ACTIONS.includes(action)) {
    throw new Error(`Invalid action "${parsed.action}".`);
  }

  const indexRaw = parsed.index;
  const index =
    indexRaw === null || indexRaw === undefined || indexRaw === ""
      ? null
      : Number(indexRaw);

  return {
    thought: String(parsed.thought ?? ""),
    action,
    index: Number.isFinite(index) ? (index as number) : null,
    value: parsed.value === null || parsed.value === undefined ? null : String(parsed.value),
    summary: parsed.summary === null || parsed.summary === undefined ? null : String(parsed.summary)
  };
}
