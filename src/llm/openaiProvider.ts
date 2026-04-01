import OpenAI from "openai";
import type { LLMProvider } from "./interface";

export class OpenAIProvider implements LLMProvider {
  private readonly client: OpenAI;
  private readonly model: string;

  public constructor(apiKey: string, model: string) {
    this.client = new OpenAI({ apiKey });
    this.model = model;
  }

  public async generateAnswer(prompt: string): Promise<string> {
    const response = await this.client.responses.create({
      model: this.model,
      input: prompt
    });

    const answer = response.output_text?.trim();
    if (!answer) {
      throw new Error("OpenAI returned an empty response.");
    }

    return answer;
  }
}
