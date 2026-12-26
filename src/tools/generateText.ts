import { z } from "zod";
import { logUsage } from "../lib/usage.js";
import { defaultModelFor, estimateCost } from "../models/registry.js";
import {
  type Backend,
  defaultBackend,
  generateText as providerGenerate,
} from "../providers/gemini.js";
import {
  assertGeminiProvider,
  backendInput,
  budgetGuard,
  errorResult,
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
    await logUsage({
      ts: new Date().toISOString(),
      tool: "generate_text",
      model: result.model,
      backend: args.backend ?? defaultBackend(),
      promptTokens: result.usage?.promptTokens,
      completionTokens: result.usage?.completionTokens,
      costUsd: estimateCost(result.model, {
        promptTokens: result.usage?.promptTokens,
        completionTokens: result.usage?.completionTokens,
      }),
    });

    if (result.noTextReason) {
      return errorResult(
        `Model ${result.model} returned no text (${result.noTextReason}).`,
      );
    }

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
