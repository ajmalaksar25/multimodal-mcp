import { z } from "zod";
import {
  listModels,
  type Capability,
  type Provider,
} from "../models/registry.js";

export const listModelsInputSchema = {
  capability: z
    .enum([
      "text",
      "image_understanding",
      "video_understanding",
      "image_generation",
      "video_generation",
      "audio_understanding",
      "embedding",
    ])
    .optional()
    .describe("Filter to models supporting this capability."),
  provider: z
    .enum(["gemini", "vertex", "openrouter"])
    .optional()
    .describe("Filter to models from this provider."),
  include_paid: z
    .boolean()
    .optional()
    .describe("Include models in the 'paid' cost tier (default: true)."),
};

export interface ListModelsArgs {
  capability?: Capability;
  provider?: Provider;
  include_paid?: boolean;
}

export function handleListModels(args: ListModelsArgs) {
  const models = listModels({
    capability: args.capability,
    provider: args.provider,
    includePaid: args.include_paid,
  });
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ models, count: models.length }, null, 2),
      },
    ],
  };
}
