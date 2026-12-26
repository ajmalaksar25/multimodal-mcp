import { z } from "zod";
import { defaultModelFor } from "../models/registry.js";
import {
  type Backend,
  generateText as providerGenerate,
} from "../providers/gemini.js";
import {
  assertGeminiProvider,
  backendInput,
  budgetGuard,
  errorResult,
  recordCall,
  usageOutput,
} from "./shared.js";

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
    backend: backendInput,
  },
  outputSchema: {
    text: z.string(),
    model: z.string(),
    ...usageOutput,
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
  backend?: Backend;
}

export async function handleGenerateText(args: GenerateTextArgs) {
  try {
    const modelId = args.model ?? defaultModelFor("text")?.id;
    if (!modelId) {
      return errorResult("No text-capable model available in registry.");
    }
    const providerError = assertGeminiProvider(modelId);
    if (providerError) return errorResult(providerError);
    const blocked = await budgetGuard();
    if (blocked) return blocked;

    const result = await providerGenerate({
      model: modelId,
      prompt: args.prompt,
      system: args.system,
      temperature: args.temperature,
      maxOutputTokens: args.max_output_tokens,
      backend: args.backend,
    });
    const cost = await recordCall({
      tool: "generate_text",
      model: result.model,
      backend: args.backend,
      usage: result.usage,
    });

    if (result.noTextReason) {
      const failed = errorResult(
        `Model ${result.model} returned no text (${result.noTextReason}).`,
      );
      return { ...failed, content: [...failed.content, cost.block] };
    }

    const output = {
      text: result.text,
      model: result.model,
      usage: result.usage,
      ...cost.fields,
    };
    return {
      content: [{ type: "text" as const, text: result.text }, cost.block],
      structuredContent: output,
    };
  } catch (error) {
    return errorResult(
      `generate_text failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
