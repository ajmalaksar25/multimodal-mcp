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
  // USD prices, paid/standard tier, approximate, as of 2026-06
  // (https://ai.google.dev/gemini-api/docs/pricing). Used only for cost
  // estimation in usage stats; absent prices yield an "unknown" estimate.
  pricePer1MInput?: number;
  pricePer1MOutput?: number;
  pricePerImage?: number;
}

export const MODELS: ModelEntry[] = [
  {
    id: "gemini-2.5-flash",
    provider: "gemini",
    displayName: "Gemini 2.5 Flash",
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
    pricePer1MOutput: 2.5,
  },
  {
    id: "gemini-2.5-pro",
    provider: "gemini",
    displayName: "Gemini 2.5 Pro",
    capabilities: [
      "text",
      "image_understanding",
      "video_understanding",
      "audio_understanding",
    ],
    costTier: "paid",
    contextWindow: 2_000_000,
    notes: "Higher quality reasoning, longer context.",
    // Base tier (prompts <=200k tokens); higher above that.
    pricePer1MInput: 1.25,
    pricePer1MOutput: 10,
  },
  {
    id: "gemini-2.5-flash-image",
    provider: "gemini",
    displayName: "Gemini 2.5 Flash Image (Nano Banana)",
    capabilities: ["image_generation"],
    costTier: "cheap",
    notes: "Default image-generation model; cheap text-to-image and edits.",
    pricePer1MInput: 0.3,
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
    id: "gemini-3-pro-image-preview",
    provider: "gemini",
    displayName: "Gemini 3 Pro Image (preview)",
    capabilities: ["image_generation"],
    costTier: "paid",
    notes:
      "Gemini 3 Pro image generation; preview, paid tier. Requires confirm_paid: true.",
    pricePer1MInput: 2,
    // Per-image price for 1K/2K output; 4K is ~$0.24.
    pricePerImage: 0.134,
  },
];

export interface ListFilter {
  capability?: Capability;
  provider?: Provider;
  includePaid?: boolean;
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
  });
}

export function findModel(id: string): ModelEntry | undefined {
  return MODELS.find((m) => m.id === id);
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
  promptTokens?: number;
  completionTokens?: number;
  imageCount?: number;
}

// Estimate the USD cost of a call from the model's price entry. Image-gen
// models bill per image (pricePerImage); others bill per output token. Returns
// undefined when no applicable price is known, so callers can show "unknown".
export function estimateCost(
  modelId: string,
  usage: UsageCounts,
): number | undefined {
  const m = findModel(modelId);
  if (!m) return undefined;
  let cost = 0;
  let known = false;
  if (m.pricePer1MInput != null && usage.promptTokens != null) {
    cost += (usage.promptTokens / 1_000_000) * m.pricePer1MInput;
    known = true;
  }
  if (m.pricePerImage != null && usage.imageCount != null) {
    cost += usage.imageCount * m.pricePerImage;
    known = true;
  } else if (m.pricePer1MOutput != null && usage.completionTokens != null) {
    cost += (usage.completionTokens / 1_000_000) * m.pricePer1MOutput;
    known = true;
  }
  // Round to micro-dollars so stored/aggregated values stay free of float noise.
  return known ? Math.round(cost * 1_000_000) / 1_000_000 : undefined;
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
