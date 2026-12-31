import { z } from "zod";
import { errorMessage } from "../lib/errors.js";
import { callModel } from "../models/registry.js";
import {
  AT_MOST,
  backendInput,
  errorResult,
  maxTextTokens,
  providerInput,
  recordCall,
  reserveBudget,
  resolveSelection,
  runReserved,
  usageOutput,
} from "./shared.js";

export const generateTextConfig = {
  title: "Generate Text",
  description:
    "Generate text from a connected provider's model. Useful for cheap structured output or a second-opinion call. Defaults to a cheap text-capable model.",
  inputSchema: {
    prompt: z.string().min(1).describe("The user prompt."),
    model: z
      .string()
      .optional()
      .describe(
        "Model id (optionally 'provider:nativeId'). Defaults to a cheap text-capable model.",
      ),
    system: z.string().optional().describe("Optional system instruction."),
    temperature: z.number().min(0).max(2).optional(),
    max_output_tokens: z.number().int().positive().optional(),
    provider: providerInput,
    backend: backendInput,
  },
  outputSchema: {
    text: z.string(),
    model: z.string(),
    provider: z.string(),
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
  provider?: string;
  backend?: string;
}

export async function handleGenerateText(args: GenerateTextArgs) {
  try {
    const selected = await resolveSelection(args, "text");
    if ("error" in selected) return selected.error;
    const { provider, model } = selected;

    const reservation = await reserveBudget(selected, {
      promptTokens: maxTextTokens(args.system, args.prompt),
      completionTokens: args.max_output_tokens ?? AT_MOST.outputTokens,
    });
    if ("error" in reservation) return reservation.error;

    const result = await callModel(selected, "text", () =>
      runReserved(reservation, () =>
        provider.generateText({
          model: model.id,
          prompt: args.prompt,
          system: args.system,
          temperature: args.temperature,
          maxOutputTokens: args.max_output_tokens,
        }),
      ),
    );
    const cost = await recordCall({
      tool: "generate_text",
      providerId: provider.id,
      model,
      reservation,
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
      provider: provider.id,
      usage: result.usage,
      ...cost.fields,
    };
    return {
      content: [{ type: "text" as const, text: result.text }, cost.block],
      structuredContent: output,
    };
  } catch (error) {
    return errorResult(`generate_text failed: ${errorMessage(error)}`);
  }
}
