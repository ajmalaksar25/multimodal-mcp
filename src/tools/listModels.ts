import { z } from "zod";
import {
  type Capability,
  listModels,
  type Provider,
} from "../models/registry.js";
import { errorResult } from "./shared.js";

const capabilityEnum = [
  "text",
  "image_understanding",
  "video_understanding",
  "image_generation",
  "video_generation",
  "audio_understanding",
  "embedding",
] as const;

const providerEnum = ["gemini", "vertex", "openrouter"] as const;
const costTierEnum = ["free", "cheap", "paid"] as const;

export const listModelsConfig = {
  title: "List Models",
  description:
    "List models available in the multimodal MCP registry. Optional filters: capability, provider, include_paid.",
  inputSchema: {
    capability: z
      .enum(capabilityEnum)
      .optional()
      .describe("Filter to models supporting this capability."),
    provider: z
      .enum(providerEnum)
      .optional()
      .describe("Filter to models from this provider."),
    include_paid: z
      .boolean()
      .optional()
      .describe("Include paid-tier models (default: true)."),
  },
  outputSchema: {
    models: z.array(
      z.object({
        id: z.string(),
        provider: z.enum(providerEnum),
        displayName: z.string(),
        capabilities: z.array(z.enum(capabilityEnum)),
        costTier: z.enum(costTierEnum),
        contextWindow: z.number().optional(),
        notes: z.string().optional(),
        pricePer1MInput: z.number().optional(),
        pricePer1MCachedInput: z.number().optional(),
        pricePer1MOutput: z.number().optional(),
        pricePer1MImageOutput: z.number().optional(),
        vertexRegionalRate: z.number().optional(),
        pricePerImage: z.number().optional(),
        pricePerImage4K: z.number().optional(),
      }),
    ),
    count: z.number(),
  },
  annotations: {
    title: "List Models",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

export interface ListModelsArgs {
  capability?: Capability;
  provider?: Provider;
  include_paid?: boolean;
}

export async function handleListModels(args: ListModelsArgs) {
  try {
    const models = listModels({
      capability: args.capability,
      provider: args.provider,
      includePaid: args.include_paid,
    });
    const output = { models, count: models.length };
    return {
      content: [
        { type: "text" as const, text: JSON.stringify(output, null, 2) },
      ],
      structuredContent: output,
    };
  } catch (error) {
    return errorResult(
      `list_models failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
