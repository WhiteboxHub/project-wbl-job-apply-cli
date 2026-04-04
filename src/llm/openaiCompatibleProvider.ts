import OpenAI from "openai";
import type { LLMProvider } from "./interface";

/** Chat Completions against OpenAI or any OpenAI-compatible HTTP API (Groq, Ollama, OpenRouter, etc.). */
export class OpenAICompatibleProvider implements LLMProvider {
  private readonly client: OpenAI;
  private readonly model: string;

  public constructor(apiKey: string, model: string, baseURL?: string) {
    this.client = new OpenAI({
      apiKey,
      baseURL: baseURL?.trim() ? baseURL.trim().replace(/\/+$/, "") : undefined
    });
    this.model = model;
  }

  public async generateAnswer(prompt: string): Promise<string> {
    const response = await this.client.chat.completions.create({
      model: this.model,
      messages: [{ role: "user", content: prompt }]
    });

    const answer = response.choices[0]?.message?.content?.trim();
    if (!answer) {
      throw new Error("The language model returned an empty response.");
    }

    return answer;
  }
}
