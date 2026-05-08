import { z } from "zod";
import { defaultModelFor, findModel } from "../models/registry.js";
import { generateText as providerGenerate } from "../providers/gemini.js";

export const generateTextConfig = {
  title: "Generate Text",
  description:
    "Generate text from a Gemini model. Useful for cheap structured output or a second-opinion call. Defaults to a cheap text-capable model.",
  inputSchema: {
    prompt: z.string().min(1).describe("The user prompt."),
    model: z
      .string()
      .optional()
      .describe("Model id. Defaults to a cheap text-capable model."),
    system: z.string().optional().describe("Optional system instruction."),
    temperature: z.number().min(0).max(2).optional(),
    max_output_tokens: z.number().int().positive().optional(),
  },
  outputSchema: {
    text: z.string(),
    model: z.string(),
    usage: z
      .object({
        promptTokens: z.number().optional(),
        completionTokens: z.number().optional(),
      })
      .optional(),
  },
  annotations: {
    title: "Generate Text",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
};

export interface GenerateTextArgs {
  prompt: string;
  model?: string;
  system?: string;
  temperature?: number;
  max_output_tokens?: number;
}

export async function handleGenerateText(args: GenerateTextArgs) {
  try {
    const modelId = args.model ?? defaultModelFor("text")?.id;
    if (!modelId) {
      return errorResult("No text-capable model available in registry.");
    }
    const entry = findModel(modelId);
    if (entry && entry.provider !== "gemini") {
      return errorResult(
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
    const output = {
      text: result.text,
      model: result.model,
      usage: result.usage,
    };
    return {
      content: [{ type: "text" as const, text: result.text }],
      structuredContent: output,
    };
  } catch (error) {
    return errorResult(
      `generate_text failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}
