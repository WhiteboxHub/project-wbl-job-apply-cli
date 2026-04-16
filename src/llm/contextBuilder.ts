import type { QAPair } from "../config/types";

export interface BuiltContext {
  exactQaAnswer: string | null;
  prompt: string;
}

export type PromptMode = "field" | "leadership";

export class ContextBuilder {
  public constructor(
    private readonly resumeJson: Record<string, unknown>,
    private readonly qaPairs: QAPair[]
  ) { }

  public build(question: string, jobDescription: string, options?: string[], mode: PromptMode = "field"): BuiltContext {
    const exactQaAnswer = mode === "field" ? this.findExactQaAnswer(question) : null;
    const mergedContext = {
      resume: this.resumeJson,
      customQaPairs: this.qaPairs
    };

    const optionsText = options && options.length > 0
      ? `\nAVAILABLE OPTIONS (Select EXACTLY one from this list):\n- ${options.join("\n- ")}`
      : "";

    if (mode === "leadership") {
      return {
        exactQaAnswer: null,
        prompt: `ROLE: You are the Lead Automation Engineer and Decision Controller.
The automation is currently STUCK or UNCERTAIN.

CURRENT PAGE STATE:
${question} (This contains the DOM snippet or Page context)

JOB CONTEXT:
${jobDescription || "Not available"}

CANDIDATE PROFILE (JSON):
${JSON.stringify(mergedContext)}

DIRECTIVE:
Analyze the state. Determine the next logical interaction to complete the application.
Possible actions: "CLICK_BUTTON:<name>", "FILL_FIELD:<name>", "WAIT", "REFRESH", "CLOSE_TAB".

CRITICAL WARNING: 
- IGNORE "Sign up for email updates", "Newsletter", "Job Alerts", or "Stay in touch" forms. Look for the yellow or primary "Apply" or "Submit" button instead.
- If you detect a LOGIN WALL (headlines like "Sign in", "Join LinkedIn", "Welcome Back", or a login form), your HIGHEST PRIORITY is to "CLICK_BUTTON:Sign in" or navigate through the login prompt.
- If you see "Sign in with Email", click it immediately.
- If multiple buttons exist, prioritize the one most likely to start or finish the actual JOB APPLICATION.

Return ONLY the action in the format: ACTION: <choice>. No explanations.`
      };
    }

    return {
      exactQaAnswer,
      prompt: `ROLE: You are the Lead Automation Engineer and Decision Controller for a job application submission engine.
      
CANDIDATE DATA (JSON):
${JSON.stringify(mergedContext)}

JOB CONTEXT:
${jobDescription || "Not available"}
${optionsText}

FIELD/QUESTION:
"${question}"

ENGINEERING DIRECTIVES:
1. AUTHORITY: You are in control of an automation script. Your decisions determine success. If a value isn't in the JSON, use your engineering judgment to provide the professional standard for this candidate.
2. PRECISION: Return ONLY the raw value. No conversational filler, no explanations, no quotes.
3. CONTEXT-AWARE: For Yes/No or Dropdowns, use the CANDIDATE DATA to make the most accurate choice from the list.
4. FORMAT:
   - LinkedIn/Social: Absolute URL only (https://...).
   - Yes/No: One word only ("Yes" or "No").
   - Text: Concise, professional plain text.

VALUE:`
    };
  }

  public buildAutonomousPrompt(pageStateJson: string, jobDescription: string, history: string[]): string {
    const mergedContext = {
      resume: this.resumeJson,
      customQaPairs: this.qaPairs
    };

    return `You are the Lead Automation Engineer in control of a browser.
Your goal is to complete the job application.

STRICT RULES:
- LEADERSHIP: If you are on a job description page, identify and CLICK the "Apply" or "Apply Now" button to start the process.
- NAVIGATION: You are authorized to click "Next", "Continue", "Apply", or "Submit" to advance.
- NO INDEXES: Do NOT use index-based targeting. Use labels, text, or placeholders.
- FOCUS: Do not click social media links or unrelated site navigation.
- LOGIN: If a login screen is visible, prioritize signing in.
- WORKDAY: If Workday options exist, select "Autofill with Resume" or "Apply Manually". 
- RECOVERY: If you are stuck in a loop, try an alternative button (e.g., "Apply Manually") or search for a form.

CANDIDATE DATA (JSON):
${JSON.stringify(mergedContext)}

JOB DESCRIPTION:
${jobDescription || "Not available"}

ACTION HISTORY:
${history.join("\n") || "No actions taken yet."}

CURRENT UI STATE (JSON):
${pageStateJson}

Return JSON:
{
  "action": "click" | "fill" | "select" | "submit" | "skip",
  "target": {
    "text": "...",
    "label": "...",
    "placeholder": "..."
  },
  "value": "...",
  "reason": "short explanation"
}`;
  }

  private findExactQaAnswer(question: string): string | null {
    const normalizedQuestion = normalize(question);
    const match = this.qaPairs.find((pair) => normalize(pair.question) === normalizedQuestion);
    return match?.answer ?? null;
  }
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}
