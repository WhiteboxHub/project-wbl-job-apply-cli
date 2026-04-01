import type { QAPair } from "../config/types";

export interface BuiltContext {
  exactQaAnswer: string | null;
  prompt: string;
}

export class ContextBuilder {
  public constructor(
    private readonly resumeJson: Record<string, unknown>,
    private readonly qaPairs: QAPair[]
  ) {}

  public build(question: string, jobDescription: string): BuiltContext {
    const exactQaAnswer = this.findExactQaAnswer(question);
    const mergedContext = {
      resume: this.resumeJson,
      customQaPairs: this.qaPairs
    };

    return {
      exactQaAnswer,
      prompt: `You are filling a job application for a candidate.

Rules:
- Use only information explicitly supported by the resume or the custom Q&A.
- Do not invent employers, education, certifications, years of experience, or technical skills.
- If the answer is not fully supported, respond conservatively and state only what is supported.

Candidate context:
${JSON.stringify(mergedContext, null, 2)}

Job description:
${jobDescription || "No job description was captured from the page."}

Question:
${question}

Return a short professional answer grounded only in the provided context.`
    };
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
