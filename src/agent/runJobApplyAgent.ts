import type { Page } from "playwright";
import { executeAgentStep } from "./executeAction";
import { parseAgentModelStep } from "./parseAgentJson";
import { capturePageSnapshot, formatSnapshot, type PageSnapshot } from "./snapshot";
import type { AgentModelStep, AgentRunOptions } from "./types";
import type { LLMProvider } from "../llm/interface";
import type { Logger } from "../utils/logger";

/** First N-1 steps must never end with "done" (models often quit immediately). */
const MIN_STEPS_BEFORE_DONE = 18;

const DEFAULT_GOAL = `You are acting as a trusted proxy — a real human being who is applying to this job ON BEHALF of the candidate. You know this person well: their background, skills, and experience are in CANDIDATE CONTEXT below. Your job is to complete the application exactly as they would if they were sitting at the keyboard.

RULES OF A DILIGENT PROXY:
1. You do NOT give up, skip, or mark "done" until you have genuinely attempted the full application flow: found the job → clicked Apply → filled every field → submitted.
2. After every action, LOOK AT THE PAGE carefully. If you see any of the following, handle them before moving on:
   - Error messages (red text, banners, "required field", "invalid", "please fix", etc.)
   - Validation failures on form fields
   - CAPTCHA or verification prompts (describe them in summary and abort only if truly unsolvable)
   - Unexpected redirects or login walls
   - Modal dialogs or overlays blocking the form
   If an error is visible, your NEXT action must address it (re-fill the field, select a correct option, dismiss the dialog, etc.).
3. Never invent or fabricate any fact. Use ONLY information from CANDIDATE CONTEXT. If a required field has no matching information, leave it blank or enter "N/A" — do not guess.
4. For checkboxes: only check consent/legal boxes when the label explicitly requires agreement to proceed. Do not check optional marketing opt-ins.
5. Scroll down before concluding that a page has no Apply button — it may be below the fold.
6. After submitting, confirm success by checking for a confirmation message, "Application submitted", or a thank-you page before using "done".
7. Use "abort" ONLY for: genuinely broken pages with no recovery path, missing credentials that block login, or CAPTCHAs you cannot solve.
8. "done" requires a thorough summary: which job you applied to, what you filled in, and confirmation of submission — or the exact reason you could not complete it.

You are this person's trusted stand-in. Be thorough, careful, and persistent.`;

function buildPrompt(snapshotText: string, resumeSummary: string, history: string[], mission?: string): string {
  const goal = [mission?.trim(), DEFAULT_GOAL].filter(Boolean).join("\n\n");

  return `You control a real browser and are applying to a job ON BEHALF of the candidate described in CANDIDATE CONTEXT. Reply with ONLY a single JSON object (no prose outside JSON):
{"thought":"one short sentence describing what you see and what you plan to do","action":"click|fill|select|scroll_down|done|abort","index":null or number,"value":null or string,"summary":null or string}

ACTION RULES:
- "index" must be the element number from the Elements list (the number before the first ":").
- "fill" and "select" require "index" and "value". For "select", use the exact visible option label.
- "click" requires "index". "scroll_down" uses no index.
- "done" and "abort" require a non-empty "summary" of at least one full sentence. Set index and value to null.
- Do NOT use "done" until you have clicked Apply, filled the form, and submitted it. Premature "done" will be rejected.

ERROR HANDLING — CHECK THE PAGE AFTER EVERY STEP:
- If you see red text, banners, "required", "invalid", or any error message → your NEXT action must fix it.
- If a field was rejected → re-fill it with a corrected or alternative value from CANDIDATE CONTEXT.
- If a dialog/modal appeared → dismiss or interact with it before continuing.
- If a CAPTCHA appeared → describe it in "thought" and use "abort" with a detailed summary if unsolvable.
- If you are redirected to a login page → use "abort" with a summary explaining the blocker.

${goal}

CANDIDATE CONTEXT (use ONLY these facts; never invent information):
${resumeSummary}

${snapshotText}

RECENT STEP LOG (your action history):
${history.length ? history.slice(-12).join("\n") : "(none — this is your first step)"}

Next JSON:`;
}

function getPrematureDoneRejection(
  stepIndex: number,
  snap: PageSnapshot,
  history: string[],
  parsed: AgentModelStep
): string | null {
  if (stepIndex < MIN_STEPS_BEFORE_DONE) {
    return `Illegal "done" on step ${stepIndex + 1}: you must run at least ${MIN_STEPS_BEFORE_DONE} steps (scroll, click Apply, fill form, submit). Respond with click, fill, select, or scroll_down.`;
  }

  const summary = (parsed.summary ?? "").trim();
  if (summary.length < 40) {
    return `"done" needs a real summary (≥40 characters): what job, what you submitted, or the exact blocker. Try again.`;
  }

  const joined = history.join("\n");
  const didInteract = /\| Clicked index|\| Filled index|\| Selected option/i.test(joined);
  const onWblDash = /whitebox-learning\.com\/user_dashboard/i.test(snap.url);

  if (onWblDash && !didInteract) {
    return `You are still on user_dashboard with no successful click/fill in the log. Pick an Apply/Easy Apply index from Elements (or scroll_down first) and click it.`;
  }

  return null;
}

export interface AgentRunResult {
  status: "completed" | "aborted" | "max_steps";
  summary: string;
  steps: number;
}

export async function runJobApplyAgent(
  page: Page,
  llm: LLMProvider,
  logger: Logger,
  options: AgentRunOptions
): Promise<AgentRunResult> {
  const history: string[] = [];
  let lastSignature = "";
  let repeatStuck = 0;

  for (let step = 0; step < options.maxSteps; step += 1) {
    const snap = await capturePageSnapshot(page);
    const snapshotText = formatSnapshot(snap);
    const prompt = buildPrompt(snapshotText, options.resumeSummary, history, options.mission);

    let parsed;
    try {
      const raw = await llm.generateAnswer(prompt);
      parsed = parseAgentModelStep(raw);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Agent parse/model error: ${msg}`);
      return { status: "aborted", summary: msg, steps: step + 1 };
    }

    logger.info(`[agent] ${parsed.thought} → ${parsed.action}`);

    const sig = `${parsed.action}:${parsed.index ?? ""}:${parsed.value ?? ""}`;
    if (sig === lastSignature) {
      repeatStuck += 1;
    } else {
      repeatStuck = 0;
      lastSignature = sig;
    }
    if (repeatStuck >= 4) {
      return {
        status: "aborted",
        summary: "Agent repeated the same action; stopping.",
        steps: step + 1
      };
    }

    if (parsed.action === "done") {
      const premature = getPrematureDoneRejection(step, snap, history, parsed);
      if (premature) {
        history.push(`SYSTEM: ${premature}`);
        logger.warn(`[agent] Rejected premature done: ${premature}`);
        await page.waitForTimeout(200);
        continue;
      }
      return {
        status: "completed",
        summary: parsed.summary ?? "Finished.",
        steps: step + 1
      };
    }

    if (parsed.action === "abort") {
      return {
        status: "aborted",
        summary: parsed.summary ?? "Aborted.",
        steps: step + 1
      };
    }

    try {
      const note = await executeAgentStep(page, parsed);
      history.push(`Step ${step + 1}: ${parsed.thought} | ${note}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      history.push(`Step ${step + 1}: ERROR ${msg}`);
      logger.warn(`Agent action failed: ${msg}`);
    }

    await page.waitForTimeout(300);
  }

  return {
    status: "max_steps",
    summary: `Reached max steps (${options.maxSteps}).`,
    steps: options.maxSteps
  };
}