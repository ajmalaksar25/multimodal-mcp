import { z } from "zod";
import { errorMessage } from "../lib/errors.js";
import {
  type Capability,
  defaultFor,
  listModels,
  mayBePaid,
  type ProviderModel,
  priceLabel,
  providerStatus,
  qualifiedId,
} from "../models/registry.js";
import { errorResult, TOOL_FOR } from "./shared.js";

const capabilities = Object.keys(TOOL_FOR) as [Capability, ...Capability[]];

export const listModelsConfig = {
  title: "List Models",
  description:
    "The connected providers and each tool's default model or, with capability or query, the matching models with prices. Only needed to pick another model than the default.",
  inputSchema: {
    capability: z
      .enum(capabilities)
      .optional()
      .describe("Models that can do this."),
    query: z
      .string()
      .optional()
      .describe("Words in the model's id or name, e.g. 'flash image'."),
    provider: z
      .string()
      .optional()
      .describe("gemini, vertex, openai or openrouter."),
    include_paid: z.boolean().optional().describe("Default: true."),
    refresh: z
      .boolean()
      .optional()
      .describe("Ask the providers now. The saved lists are renewed daily."),
  },
  outputSchema: {
    providers: z
      .array(
        z.object({
          id: z.string(),
          connected: z.boolean(),
          connect_with: z
            .string()
            .optional()
            .describe("The setting that connects it."),
        }),
      )
      .optional(),
    tools: z
      .array(
        z.object({
          tool: z.string(),
          capability: z.enum(capabilities),
          default_model: z.string().optional(),
          models: z.number().describe("How many models can do this."),
        }),
      )
      .optional(),
    models: z
      .array(
        z.object({
          id: z.string(),
          default: z.boolean().optional(),
          price: z.string().optional(),
          confirm_paid: z
            .boolean()
            .optional()
            .describe("Generating with it needs confirm_paid: true."),
          capabilities: z.array(z.string()).optional(),
          about: z.string().optional(),
        }),
      )
      .optional(),
    count: z.number().optional(),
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
  query?: string;
  provider?: string;
  include_paid?: boolean;
  refresh?: boolean;
}

export async function handleListModels(args: ListModelsArgs) {
  try {
    const models = await listModels({
      capability: args.capability,
      provider: args.provider,
      includePaid: args.include_paid,
      refresh: args.refresh,
    });
    const output =
      args.capability || args.query
        ? await matching(models, args)
        : await overview(models, args.provider);
    return {
      content: [{ type: "text" as const, text: JSON.stringify(output) }],
      structuredContent: output,
    };
  } catch (error) {
    return errorResult(`list_models failed: ${errorMessage(error)}`);
  }
}

async function overview(models: ProviderModel[], provider?: string) {
  const providers = providerStatus().filter(
    (p) => !provider || p.id === provider,
  );
  const tools = await Promise.all(
    capabilities.map(async (capability) => {
      const able = models.filter((m) => m.capabilities.includes(capability));
      const chosen =
        able.length > 0 ? await defaultFor(capability, provider) : undefined;
      return {
        tool: TOOL_FOR[capability] as string,
        capability,
        default_model: chosen && qualifiedId(chosen),
        models: able.length,
      };
    }),
  );
  return { providers, tools: tools.filter((t) => t.models > 0) };
}

async function matching(models: ProviderModel[], args: ListModelsArgs) {
  const { capability, provider } = args;
  const words = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const ids = new Set(models.map(qualifiedId));
  const isCopy = (id: string): boolean => {
    const undated = id.replace(/-(\d{4}-\d{2}-\d{2}|\d{2}-\d{4}|\d{3,4})$/, "");
    return undated !== id && ids.has(undated);
  };
  const found = models.filter((m) => {
    const name = `${qualifiedId(m)} ${m.displayName}`.toLowerCase();
    return words.length > 0
      ? words.every((w) => name.includes(w))
      : !isCopy(qualifiedId(m));
  });
  const chosen = capability && (await defaultFor(capability, provider));
  const isDefault = (m: ProviderModel): boolean =>
    m.id === chosen?.id && m.provider === chosen.provider;
  const rank = (m: ProviderModel): number =>
    isDefault(m) ? 0 : priceLabel(m) ? 1 : 2;
  const rows = found
    .sort((a, b) => rank(a) - rank(b))
    .map((m) => ({
      id: qualifiedId(m),
      default: isDefault(m) || undefined,
      price: priceLabel(m),
      confirm_paid: needsConfirmation(m) || undefined,
      capabilities: capability ? undefined : m.capabilities,
      about: m.description,
    }));
  return { models: rows, count: rows.length };
}

function needsConfirmation(m: ProviderModel): boolean {
  if (m.capabilities.includes("video_generation")) return true;
  return m.capabilities.includes("image_generation") && mayBePaid(m);
}
