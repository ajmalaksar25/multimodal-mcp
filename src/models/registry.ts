export type Capability =
  | "text"
  | "image_understanding"
  | "video_understanding"
  | "image_generation"
  | "video_generation"
  | "audio_understanding"
  | "embedding";

export type Provider = "gemini" | "vertex" | "openrouter";

export type CostTier = "free" | "cheap" | "paid";

export interface ModelEntry {
  id: string;
  provider: Provider;
  displayName: string;
  capabilities: Capability[];
  costTier: CostTier;
  contextWindow?: number;
  notes?: string;
  // The price table: USD, paid Standard tier, read 2026-12-26 from
  // https://ai.google.dev/gemini-api/docs/pricing (Vertex AI:
  // https://cloud.google.com/vertex-ai/generative-ai/pricing). A price left out
  // makes a call's cost unknown. Every model here charges one input rate for
  // text, images, video and audio, and none has a long-prompt tier it can reach.
  pricePer1MInput?: number;
  pricePer1MCachedInput?: number;
  pricePer1MOutput?: number; // text and thinking
  pricePer1MImageOutput?: number;
  pricePerImage?: number; // when the response doesn't count image tokens
  pricePerImage4K?: number;
  vertexRegionalRate?: number; // multiplier outside Vertex's global location
  // Prices that apply until a date, in place of the ones above.
  introductory?: {
    until: string;
    pricePer1MInput: number;
    pricePer1MCachedInput: number;
    pricePer1MOutput: number;
  };
}

export const MODELS: ModelEntry[] = [
  {
    id: "gemini-3.5-flash-lite",
    provider: "gemini",
    displayName: "Gemini 3.5 Flash-Lite",
    capabilities: [
      "text",
      "image_understanding",
      "video_understanding",
      "audio_understanding",
    ],
    costTier: "cheap",
    contextWindow: 1_000_000,
    notes: "Fast, cheap multimodal default.",
    pricePer1MInput: 0.3,
    pricePer1MCachedInput: 0.03,
    pricePer1MOutput: 2.5,
    vertexRegionalRate: 1.1,
  },
  {
    id: "gemini-3.8-flash",
    provider: "gemini",
    displayName: "Gemini 3.8 Flash",
    capabilities: [
      "text",
      "image_understanding",
      "video_understanding",
      "audio_understanding",
    ],
    costTier: "paid",
    contextWindow: 1_000_000,
    notes: "Higher quality reasoning.",
    pricePer1MInput: 1.5,
    pricePer1MCachedInput: 0.15,
    pricePer1MOutput: 7.5,
    vertexRegionalRate: 1.1,
    introductory: {
      until: "2027-01-01T00:00:00Z",
      pricePer1MInput: 0.75,
      pricePer1MCachedInput: 0.075,
      pricePer1MOutput: 3.75,
    },
  },
  {
    id: "gemini-3.1-flash-lite-image",
    provider: "gemini",
    displayName: "Gemini 3.1 Flash-Lite Image (Nano Banana 2 Lite)",
    capabilities: ["image_generation"],
    costTier: "cheap",
    notes:
      "Default image-generation model; cheap, fast text-to-image and edits at 1K. On Vertex AI it is served only from the global location.",
    pricePer1MInput: 0.25,
    pricePer1MOutput: 1.5,
    pricePer1MImageOutput: 30,
    pricePerImage: 0.0336,
  },
  {
    id: "gemini-2.5-flash-image",
    provider: "gemini",
    displayName: "Gemini 2.5 Flash Image (Nano Banana)",
    capabilities: ["image_generation"],
    costTier: "cheap",
    notes:
      "Google shuts it down on 2027-03-15; use gemini-3.1-flash-lite-image.",
    pricePer1MInput: 0.3,
    pricePer1MOutput: 2.5,
    pricePer1MImageOutput: 30,
    pricePerImage: 0.039,
  },
  {
    id: "nano-banana-pro-preview",
    provider: "gemini",
    displayName: "Nano Banana Pro (preview)",
    capabilities: ["image_generation"],
    costTier: "paid",
    notes:
      "Higher-quality image generation; preview, paid tier. Requires confirm_paid: true.",
    // Intentionally unpriced: preview pricing isn't pinned publicly, so cost is
    // reported as unknown rather than guessed.
  },
  {
    id: "gemini-3-pro-image",
    provider: "gemini",
    displayName: "Gemini 3 Pro Image (Nano Banana Pro)",
    capabilities: ["image_generation"],
    costTier: "paid",
    notes:
      "Gemini 3 Pro image generation; paid tier. Requires confirm_paid: true.",
    pricePer1MInput: 2,
    pricePer1MOutput: 12,
    pricePer1MImageOutput: 120,
    pricePerImage: 0.134, // 1K and 2K
    pricePerImage4K: 0.24,
  },
];

export interface ListFilter {
  capability?: Capability;
  provider?: Provider;
  includePaid?: boolean;
}

// The entry with the prices that apply today.
function priced({ introductory, ...model }: ModelEntry): ModelEntry {
  if (!introductory) return model;
  const { until, ...prices } = introductory;
  return Date.now() < Date.parse(until) ? { ...model, ...prices } : model;
}

export function listModels(filter: ListFilter = {}): ModelEntry[] {
  return MODELS.filter((m) => {
    if (filter.capability && !m.capabilities.includes(filter.capability)) {
      return false;
    }
    if (filter.provider && m.provider !== filter.provider) {
      return false;
    }
    if (filter.includePaid === false && m.costTier === "paid") {
      return false;
    }
    return true;
  }).map(priced);
}

// Retired ids that AI Studio still accepts, but serves with (and bills as) the
// replacement. Vertex AI rejects them.
const REPLACED_BY: Record<string, string> = {
  "gemini-2.5-flash": "gemini-3.5-flash-lite",
  "gemini-2.5-pro": "gemini-3.8-flash",
};

export function findModel(id: string): ModelEntry | undefined {
  const model = MODELS.find((m) => m.id === id);
  return model && priced(model);
}

export function defaultModelFor(
  capability: Capability,
  includePaid = false,
): ModelEntry | undefined {
  const cheapMatch = listModels({ capability }).find(
    (m) => m.costTier !== "paid",
  );
  if (cheapMatch) return cheapMatch;
  if (includePaid) return listModels({ capability })[0];
  return undefined;
}

export interface UsageCounts {
  promptTokens?: number; // includes cachedTokens
  completionTokens?: number; // includes thoughtsTokens and imageTokens
  thoughtsTokens?: number;
  cachedTokens?: number;
  imageTokens?: number;
  imageCount?: number;
  imageSize?: string;
}

// The USD cost of a call, from the token counts the API returned. Undefined when
// a count or a price it needs is missing: an unknown cost is never shown as 0.
// `vertexLocation` is set for calls through Vertex AI.
export function estimateCost(
  modelId: string,
  usage: UsageCounts,
  vertexLocation?: string,
): number | undefined {
  const m = findModel(REPLACED_BY[modelId] ?? modelId);
  const { promptTokens, completionTokens, imageCount, imageTokens } = usage;
  if (!m || promptTokens == null) return undefined;

  // NaN marks a needed price that isn't in the table.
  const at = (tokens: number, per1M = Number.NaN): number =>
    tokens ? (tokens / 1_000_000) * per1M : 0;

  const cached = usage.cachedTokens ?? 0;
  let cost =
    at(promptTokens - cached, m.pricePer1MInput) +
    at(cached, m.pricePer1MCachedInput);

  if (imageTokens != null) {
    cost +=
      at(imageTokens, m.pricePer1MImageOutput) +
      at((completionTokens ?? imageTokens) - imageTokens, m.pricePer1MOutput);
  } else if (imageCount) {
    const perImage =
      (usage.imageSize === "4K" ? m.pricePerImage4K : undefined) ??
      m.pricePerImage;
    cost +=
      imageCount * (perImage ?? Number.NaN) +
      at(usage.thoughtsTokens ?? 0, m.pricePer1MOutput);
  } else {
    if (completionTokens == null) return undefined;
    cost += at(completionTokens, m.pricePer1MOutput);
  }

  if (vertexLocation && vertexLocation !== "global") {
    cost *= m.vertexRegionalRate ?? 1;
  }
  // Rounded so stored and summed values stay free of float noise.
  return Number.isNaN(cost) ? undefined : Math.round(cost * 1e9) / 1e9;
}

// Compact human label of a model's price, or undefined if it has no price set.
export function priceLabel(m: ModelEntry): string | undefined {
  const parts: string[] = [];
  if (m.pricePer1MInput != null) parts.push(`$${m.pricePer1MInput}/1M in`);
  if (m.pricePerImage != null) parts.push(`$${m.pricePerImage}/img`);
  else if (m.pricePer1MOutput != null)
    parts.push(`$${m.pricePer1MOutput}/1M out`);
  return parts.length > 0 ? parts.join(", ") : undefined;
}
