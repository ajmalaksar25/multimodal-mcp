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

// USD. A price left out makes the cost of a call that needs it unknown.
export interface ModelPrice {
  per1MInput?: number;
  per1MImageInput?: number; // when images cost something else than per1MInput
  per1MCachedInput?: number;
  per1MOutput?: number; // text and thinking
  per1MImageOutput?: number;
  per1MVideoOutput?: number;
  upToInputTokens?: number; // longer prompts have another price, not kept here
  // When the response doesn't count image tokens. Without a per1MInput it is
  // the whole price of an image.
  perImage?: number;
  perImage4K?: number;
  vertexRegionalRate?: number; // multiplier outside Vertex's global location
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
  promptTokens?: number; // includes cachedTokens
  completionTokens?: number; // includes thoughtsTokens and imageTokens
  thoughtsTokens?: number;
  cachedTokens?: number;
  imageInputTokens?: number;
  imageTokens?: number;
  videoTokens?: number;
  imageCount?: number;
  imageSize?: string;
  videoSeconds?: number;
  videoCount?: number;
}

// The USD cost of a call, from the counts the API returned. Undefined when a
// count or a price it needs is missing: an unknown cost is never shown as 0.
// `vertexLocation` is set for calls through Vertex AI.
export function estimateCost(
  model: ProviderModel | undefined,
  usage: UsageCounts,
  vertexLocation?: string,
): number | undefined {
  const p = model?.price;
  if (!p) return undefined;
  const cost = costOf(p, usage);
  const rate =
    vertexLocation && vertexLocation !== "global"
      ? (p.vertexRegionalRate ?? 1)
      : 1;
  // Rounded so stored and summed values stay free of float noise.
  return Number.isNaN(cost) ? undefined : Math.round(cost * rate * 1e9) / 1e9;
}

// NaN marks a count or price that is needed but missing.
function costOf(p: ModelPrice, usage: UsageCounts): number {
  const { promptTokens, completionTokens, imageCount, imageTokens } = usage;
  if (p.perSecond != null) {
    return p.perSecond * (usage.videoSeconds ?? Number.NaN);
  }
  if (p.perVideo != null) return p.perVideo * (usage.videoCount ?? Number.NaN);

  const perImage =
    (usage.imageSize === "4K" ? p.perImage4K : undefined) ??
    p.perImage ??
    Number.NaN;
  if (imageCount && p.per1MInput == null) return imageCount * perImage;
  if (promptTokens == null) return Number.NaN;
  if (p.upToInputTokens != null && promptTokens > p.upToInputTokens) {
    return Number.NaN;
  }

  const at = (tokens: number, per1M = Number.NaN): number =>
    tokens === 0 ? 0 : (tokens / 1_000_000) * per1M;
  const cached = usage.cachedTokens ?? 0;
  const images = p.per1MImageInput != null ? (usage.imageInputTokens ?? 0) : 0;
  const input =
    at(promptTokens - cached - images, p.per1MInput) +
    at(images, p.per1MImageInput) +
    at(cached, p.per1MCachedInput);

  if (p.per1MVideoOutput != null) {
    const video = usage.videoTokens ?? Number.NaN;
    return (
      input +
      at(video, p.per1MVideoOutput) +
      at((completionTokens ?? video) - video, p.per1MOutput)
    );
  }
  if (imageTokens != null) {
    return (
      input +
      at(imageTokens, p.per1MImageOutput) +
      at((completionTokens ?? imageTokens) - imageTokens, p.per1MOutput)
    );
  }
  if (imageCount) {
    return (
      input +
      imageCount * perImage +
      at(usage.thoughtsTokens ?? 0, p.per1MOutput)
    );
  }
  return input + at(completionTokens ?? Number.NaN, p.per1MOutput);
}

// Compact human label of a model's price, or undefined if it has none.
export function priceLabel(model: ProviderModel): string | undefined {
  const p = model.price;
  if (!p) return undefined;
  const parts: string[] = [];
  if (p.per1MInput != null) parts.push(`$${p.per1MInput}/1M in`);
  if (p.perImage != null) parts.push(`$${p.perImage}/img`);
  else if (p.per1MImageOutput != null)
    parts.push(`$${p.per1MImageOutput}/1M image out`);
  else if (p.per1MVideoOutput != null)
    parts.push(`$${p.per1MVideoOutput}/1M video out`);
  else if (p.perSecond != null) parts.push(`$${p.perSecond}/s`);
  else if (p.perVideo != null) parts.push(`$${p.perVideo}/clip`);
  else if (p.per1MOutput != null) parts.push(`$${p.per1MOutput}/1M out`);
  return parts.length > 0 ? parts.join(", ") : undefined;
}

// The newest model of the first family that has one, for picking a default that
// is on offer today instead of naming a model that will be retired. A family is
// a pattern whose first group is the version. A model with a known price goes
// before a newer one without.
export function newestOf(
  families: RegExp[],
  models: ProviderModel[],
): ProviderModel | undefined {
  for (const family of families) {
    const members = models
      .map((model) => ({ model, version: Number(family.exec(model.id)?.[1]) }))
      .filter(({ version }) => !Number.isNaN(version))
      .sort(
        (a, b) =>
          Number(b.model.price != null) - Number(a.model.price != null) ||
          b.version - a.version,
      );
    if (members[0]) return members[0].model;
  }
  return undefined;
}
