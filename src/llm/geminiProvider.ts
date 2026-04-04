import { GoogleGenerativeAI } from "@google/generative-ai";
import type { LLMProvider } from "./interface";

export class GeminiProvider implements LLMProvider {
  private readonly client: GoogleGenerativeAI;
  private readonly model: string;

  public constructor(apiKey: string, model: string) {
    this.client = new GoogleGenerativeAI(apiKey);
    this.model = model;
  }

  public async generateAnswer(prompt: string): Promise<string> {
    const model = this.client.getGenerativeModel({ model: this.model });
    const result = await model.generateContent(prompt);
    const answer = result.response.text().trim();
    if (!answer) {
      throw new Error("The language model returned an empty response.");
    }

    return answer;
  }
}
