import { z } from "zod";
import { generateText as providerGenerate } from "../providers/gemini.js";
import { defaultModelFor, findModel } from "../models/registry.js";

export const generateTextInputSchema = {
  prompt: z.string().min(1).describe("The user prompt."),
  model: z
    .string()
    .optional()
    .describe("Model id. Defaults to a cheap text-capable model."),
  system: z.string().optional().describe("Optional system instruction."),
  temperature: z.number().min(0).max(2).optional(),
  max_output_tokens: z.number().int().positive().optional(),
};

export interface GenerateTextArgs {
  prompt: string;
  model?: string;
  system?: string;
  temperature?: number;
  max_output_tokens?: number;
}

export async function handleGenerateText(args: GenerateTextArgs) {
  const modelId = args.model ?? defaultModelFor("text")?.id;
  if (!modelId) {
    throw new Error("No text-capable model available in registry.");
  }
  const entry = findModel(modelId);
  if (entry && entry.provider !== "gemini") {
    throw new Error(
      `Model ${modelId} is provider ${entry.provider}; only gemini is supported in M0.`,
    );
  }
  const result = await providerGenerate({
    model: modelId,
    prompt: args.prompt,
    system: args.system,
    temperature: args.temperature,
    maxOutputTokens: args.max_output_tokens,
  });
  return {
    content: [{ type: "text" as const, text: result.text }],
    structuredContent: {
      model: result.model,
      usage: result.usage,
    },
  };
}
