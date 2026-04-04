import Anthropic from "@anthropic-ai/sdk";
import type { LLMProvider } from "./interface";

export class AnthropicProvider implements LLMProvider {
  private readonly client: Anthropic;
  private readonly model: string;

  public constructor(apiKey: string, model: string) {
    this.client = new Anthropic({ apiKey });
    this.model = model;
  }

  public async generateAnswer(prompt: string): Promise<string> {
    const message = await this.client.messages.create({
      model: this.model,
      max_tokens: 8192,
      messages: [{ role: "user", content: prompt }]
    });

    const parts = message.content.filter(
      (block): block is Anthropic.TextBlock => block.type === "text"
    );
    const answer = parts.map((b) => b.text).join("").trim();
    if (!answer) {
      throw new Error("The language model returned an empty response.");
    }

    return answer;
  }
}
