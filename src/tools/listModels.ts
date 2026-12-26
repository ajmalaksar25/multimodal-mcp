import { z } from "zod";
import {
  type Capability,
  listModels,
  qualifiedId,
} from "../models/registry.js";
import { errorResult } from "./shared.js";

const capabilityEnum = [
  "text",
  "image_understanding",
  "video_understanding",
  "audio_understanding",
  "image_generation",
  "video_generation",
  "audio_generation",
  "embedding",
] as const;

const costTierEnum = ["free", "cheap", "paid"] as const;

export const listModelsConfig = {
  title: "List Models",
  description:
    "List models discovered live across connected providers. Each carries a card (description), capabilities, and price (with source) for the agent to choose from. Route deterministically with the returned qualifiedId ('provider:id'). Optional filters: capability, provider, include_paid.",
  inputSchema: {
    capability: z
      .enum(capabilityEnum)
      .optional()
      .describe("Filter to models supporting this capability."),
    provider: z
      .string()
      .optional()
      .describe(
        "Filter to models from this provider (e.g. 'gemini', 'vertex').",
      ),
    include_paid: z
      .boolean()
      .optional()
      .describe("Include paid-tier models (default: true)."),
  },
  outputSchema: {
    models: z.array(
      z.object({
        id: z.string(),
        qualifiedId: z.string(),
        provider: z.string(),
        displayName: z.string(),
        capabilities: z.array(z.enum(capabilityEnum)),
        costTier: z.enum(costTierEnum).optional(),
        contextWindow: z.number().optional(),
        description: z.string().optional(),
        price: z
          .object({
            per1MInput: z.number().optional(),
            per1MCachedInput: z.number().optional(),
            per1MOutput: z.number().optional(),
            per1MImageOutput: z.number().optional(),
            perImage: z.number().optional(),
            perImage4K: z.number().optional(),
            perSecond: z.number().optional(),
            perVideo: z.number().optional(),
            vertexRegionalRate: z.number().optional(),
            source: z.enum(["api", "overlay", "unknown"]),
          })
          .optional(),
      }),
    ),
    count: z.number(),
  },
  annotations: {
    title: "List Models",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

export interface ListModelsArgs {
  capability?: Capability;
  provider?: string;
  include_paid?: boolean;
}

export async function handleListModels(args: ListModelsArgs) {
  try {
    const models = (
      await listModels({
        capability: args.capability,
        provider: args.provider,
        includePaid: args.include_paid,
      })
    ).map((m) => ({ ...m, qualifiedId: qualifiedId(m) }));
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
