import { GoogleGenAI } from "@google/genai";
import { requireGeminiKey } from "../lib/env.js";

let _client: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  if (!_client) {
    _client = new GoogleGenAI({ apiKey: requireGeminiKey() });
  }
  return _client;
}

export interface GenerateTextOptions {
  model: string;
  prompt: string;
  system?: string;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface GenerateTextResult {
  text: string;
  model: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}

export async function generateText(
  opts: GenerateTextOptions,
): Promise<GenerateTextResult> {
  const client = getGeminiClient();
  const response = await client.models.generateContent({
    model: opts.model,
    contents: opts.prompt,
    config: {
      systemInstruction: opts.system,
      temperature: opts.temperature,
      maxOutputTokens: opts.maxOutputTokens,
    },
  });

  const text = response.text ?? "";
  const usage = response.usageMetadata
    ? {
        promptTokens: response.usageMetadata.promptTokenCount,
        completionTokens: response.usageMetadata.candidatesTokenCount,
      }
    : undefined;

  return { text, model: opts.model, usage };
}
