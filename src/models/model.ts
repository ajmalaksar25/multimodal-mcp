// Provider-neutral model data types + cost helpers. No provider/SDK imports so
// both the registry and individual connectors can depend on it without cycles.

export type Capability =
  | "text"
  | "image_understanding"
  | "video_understanding"
  | "audio_understanding"
  | "image_generation"
  | "video_generation"
  | "audio_generation"
  | "embedding";

export type CostTier = "free" | "cheap" | "paid";

export interface ModelPrice {
  per1MInput?: number;
  per1MOutput?: number;
  perImage?: number;
  perSecond?: number; // video billed per second of output
  perVideo?: number; // video billed per clip
  // Where the number came from, so a guess is never mistaken for authoritative:
  // "api" — the provider returned it; "overlay" — our maintained table;
  // "unknown" — no price known.
  source: "api" | "overlay" | "unknown";
}

// A model as exposed to the calling LLM. The `description` is the card it reads
// to choose; `id` is the provider-native id; routing keys off `provider:id`.
export interface ProviderModel {
  id: string;
  provider: string;
  displayName: string;
  description?: string;
  capabilities: Capability[];
  contextWindow?: number;
  // Curation hint (from a connector's overlay). Absent means "unknown" — paid
  // image generation is gated when this can't be shown to be free/cheap.
  costTier?: CostTier;
  price?: ModelPrice;
}

// Stable, unambiguous identity used for deterministic routing and display.
export function qualifiedId(m: Pick<ProviderModel, "id" | "provider">): string {
  return `${m.provider}:${m.id}`;
}

// The cost tier used for safety decisions (the confirm_paid gate + default
// preference). A curated overlay `costTier` wins; otherwise a model with a
// known (non-"unknown") price has verifiable cost and is treated as non-paid,
// so API/overlay-priced models from providers that don't ship a tier aren't
// over-gated. No tier and no price ⇒ undefined (cost unknown ⇒ gated).
export function effectiveCostTier(
  model: Pick<ProviderModel, "costTier" | "price">,
): CostTier | undefined {
  if (model.costTier != null) return model.costTier;
  if (model.price && model.price.source !== "unknown") return "cheap";
  return undefined;
}

export interface UsageCounts {
  promptTokens?: number;
  completionTokens?: number;
  imageCount?: number;
  videoSeconds?: number;
  videoCount?: number;
}

// Estimate the USD cost of a call from the model's price. Image-gen models bill
// per image (perImage); others bill per output token. Returns undefined when no
// applicable price is known, so callers can show "unknown".
export function estimateCost(
  model: ProviderModel | undefined,
  usage: UsageCounts,
): number | undefined {
  const p = model?.price;
  if (!p) return undefined;
  let cost = 0;
  let known = false;
  if (p.per1MInput != null && usage.promptTokens != null) {
    cost += (usage.promptTokens / 1_000_000) * p.per1MInput;
    known = true;
  }
  if (p.perImage != null && usage.imageCount != null) {
    cost += usage.imageCount * p.perImage;
    known = true;
  } else if (
    (p.perVideo != null && usage.videoCount != null) ||
    (p.perSecond != null && usage.videoSeconds != null)
  ) {
    if (p.perVideo != null && usage.videoCount != null) {
      cost += usage.videoCount * p.perVideo;
    }
    if (p.perSecond != null && usage.videoSeconds != null) {
      cost += usage.videoSeconds * p.perSecond;
    }
    known = true;
  } else if (p.per1MOutput != null && usage.completionTokens != null) {
    cost += (usage.completionTokens / 1_000_000) * p.per1MOutput;
    known = true;
  }
  // Round to micro-dollars so stored/aggregated values stay free of float noise.
  return known ? Math.round(cost * 1_000_000) / 1_000_000 : undefined;
}

// Compact human label of a model's price, or undefined if it has none.
export function priceLabel(model: ProviderModel): string | undefined {
  const p = model.price;
  if (!p) return undefined;
  const parts: string[] = [];
  if (p.per1MInput != null) parts.push(`$${p.per1MInput}/1M in`);
  if (p.perImage != null) parts.push(`$${p.perImage}/img`);
  else if (p.perSecond != null) parts.push(`$${p.perSecond}/s`);
  else if (p.perVideo != null) parts.push(`$${p.perVideo}/clip`);
  else if (p.per1MOutput != null) parts.push(`$${p.per1MOutput}/1M out`);
  return parts.length > 0 ? parts.join(", ") : undefined;
}
