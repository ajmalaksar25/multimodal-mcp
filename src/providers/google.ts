import type { Model } from "@google/genai";
import { isOffline } from "../lib/env.js";
import type { Capability, ProviderModel } from "../models/model.js";
import {
  type Backend,
  analyzeMedia as geminiAnalyzeMedia,
  generateImage as geminiGenerateImage,
  generateText as geminiGenerateText,
  generateVideo as geminiGenerateVideo,
  listRawModels,
  validateBackend,
} from "./gemini.js";
import type {
  AnalyzeMediaOptions,
  GenerateImageOptions,
  GenerateImageResult,
  GenerateResult,
  GenerateTextOptions,
  GenerateVideoOptions,
  GenerateVideoResult,
  Provider,
} from "./types.js";

// Thin overlay + static fallback for Google models. The live `models.list` API
// returns cards and token limits but NOT pricing, and only a coarse action
// list — so this table supplies prices, cost tiers, and capability corrections
// for the handful of models whose id doesn't reveal what they do (e.g.
// "nano-banana-pro-preview"). It is intentionally small: a maintained price
// overlay, not a model registry. When discovery fails (or offline mode), it
// also serves as the static seed so the surface never goes dark.
interface CatalogEntry {
  id: string;
  displayName?: string;
  description?: string;
  capabilities?: Capability[];
  costTier?: ProviderModel["costTier"];
  contextWindow?: number;
  price?: ProviderModel["price"];
}

const GEMINI_CATALOG: CatalogEntry[] = [
  {
    id: "gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    description: "Fast, cheap multimodal default.",
    capabilities: [
      "text",
      "image_understanding",
      "video_understanding",
      "audio_understanding",
    ],
    costTier: "cheap",
    contextWindow: 1_000_000,
    price: { per1MInput: 0.3, per1MOutput: 2.5, source: "overlay" },
  },
  {
    id: "gemini-2.5-pro",
    displayName: "Gemini 2.5 Pro",
    description: "Higher quality reasoning, longer context.",
    capabilities: [
      "text",
      "image_understanding",
      "video_understanding",
      "audio_understanding",
    ],
    costTier: "paid",
    contextWindow: 2_000_000,
    // Base tier (prompts <=200k tokens); higher above that.
    price: { per1MInput: 1.25, per1MOutput: 10, source: "overlay" },
  },
  {
    id: "gemini-2.5-flash-image",
    displayName: "Gemini 2.5 Flash Image (Nano Banana)",
    description:
      "Default image-generation model; cheap text-to-image and edits.",
    capabilities: ["image_generation"],
    costTier: "cheap",
    price: { per1MInput: 0.3, perImage: 0.039, source: "overlay" },
  },
  {
    id: "nano-banana-pro-preview",
    displayName: "Nano Banana Pro (preview)",
    description:
      "Higher-quality image generation; preview, paid tier. Requires confirm_paid: true.",
    capabilities: ["image_generation"],
    costTier: "paid",
    // Intentionally unpriced: preview pricing isn't pinned publicly, so cost is
    // reported as unknown rather than guessed.
  },
  {
    id: "gemini-3-pro-image-preview",
    displayName: "Gemini 3 Pro Image (preview)",
    description:
      "Gemini 3 Pro image generation; preview, paid tier. Requires confirm_paid: true.",
    capabilities: ["image_generation"],
    costTier: "paid",
    // Per-image price for 1K/2K output; 4K is ~$0.24.
    price: { per1MInput: 2, perImage: 0.134, source: "overlay" },
  },
  {
    id: "veo-3.1-generate-preview",
    displayName: "Veo 3.1 (preview)",
    description:
      "Text-to-video and image-to-video with audio; preview, paid. Requires confirm_paid: true. Long-running (30s–several min).",
    capabilities: ["video_generation"],
    costTier: "paid",
    // Approximate per-second pricing (with audio); overlay estimate.
    price: { perSecond: 0.4, source: "overlay" },
  },
  {
    id: "veo-3.1-fast-generate-preview",
    displayName: "Veo 3.1 Fast (preview)",
    description:
      "Faster, cheaper Veo 3.1 video generation; preview, paid. Requires confirm_paid: true.",
    capabilities: ["video_generation"],
    costTier: "paid",
    price: { perSecond: 0.15, source: "overlay" },
  },
  {
    id: "veo-3.1-lite-generate-preview",
    displayName: "Veo 3.1 Lite (preview)",
    description:
      "Cheapest Veo 3.1 tier; preview, paid. Requires confirm_paid: true.",
    capabilities: ["video_generation"],
    costTier: "paid",
    price: { perSecond: 0.1, source: "overlay" },
  },
];

const CATALOG_BY_ID = new Map(GEMINI_CATALOG.map((e) => [e.id, e]));

// Curated default model per capability — used only when the caller names no
// model. Not a routing rule and not the model list; just a sensible default the
// agent can always override.
const GEMINI_DEFAULTS: Partial<Record<Capability, string>> = {
  text: "gemini-2.5-flash",
  image_understanding: "gemini-2.5-flash",
  video_understanding: "gemini-2.5-flash",
  audio_understanding: "gemini-2.5-flash",
  image_generation: "gemini-2.5-flash-image",
  video_generation: "veo-3.1-fast-generate-preview",
};

// Gemini's `supportedActions` only flags `generateContent`, so capabilities are
// inferred from the id/displayName with a small pattern map (not a per-model
// table). The card is always shown to the LLM, so a missed flag isn't fatal;
// the overlay corrects the few ids whose name hides their purpose.
function inferCapabilities(id: string, displayName?: string): Capability[] {
  const s = `${id} ${displayName ?? ""}`.toLowerCase();
  if (/embedding|gemini-embed/.test(s)) return ["embedding"];
  if (/imagen|\bimage\b|-image(-|$)/.test(s)) return ["image_generation"];
  if (/\bveo\b|-video(-|$)/.test(s)) return ["video_generation"];
  if (/\btts\b|-tts(-|$)|text-to-speech|\blyria\b/.test(s)) {
    return ["audio_generation"];
  }
  return [
    "text",
    "image_understanding",
    "video_understanding",
    "audio_understanding",
  ];
}

function fromCatalog(entry: CatalogEntry, providerId: string): ProviderModel {
  return {
    id: entry.id,
    provider: providerId,
    displayName: entry.displayName ?? entry.id,
    description: entry.description,
    capabilities:
      entry.capabilities ?? inferCapabilities(entry.id, entry.displayName),
    contextWindow: entry.contextWindow,
    costTier: entry.costTier,
    price: entry.price,
  };
}

// Map a live SDK Model to a ProviderModel, then layer the overlay (price, cost
// tier, capability corrections) on top of the inferred card.
function fromLive(m: Model, providerId: string): ProviderModel {
  const id = (m.name ?? "").replace(/^models\//, "");
  const overlay = CATALOG_BY_ID.get(id);
  return {
    id,
    provider: providerId,
    displayName: m.displayName ?? overlay?.displayName ?? id,
    description: m.description ?? overlay?.description,
    capabilities: overlay?.capabilities ?? inferCapabilities(id, m.displayName),
    contextWindow: m.inputTokenLimit ?? overlay?.contextWindow,
    costTier: overlay?.costTier,
    price: overlay?.price,
  };
}

// A Google connector. Instantiated once as `gemini` (AI Studio) and once as
// `vertex` (Vertex AI); both share the SDK adapter, differing only in the
// backend used to build the client. This makes `vertex` a peer provider rather
// than a Google-only "backend".
export class GoogleProvider implements Provider {
  constructor(
    readonly id: string,
    private readonly backend: Backend,
  ) {}

  async listModels(): Promise<ProviderModel[]> {
    if (isOffline()) return GEMINI_CATALOG.map((e) => fromCatalog(e, this.id));
    try {
      const live = await listRawModels(this.backend);
      const models = live
        .filter((m) => m.name)
        .map((m) => fromLive(m, this.id));
      return models.length > 0
        ? models
        : GEMINI_CATALOG.map((e) => fromCatalog(e, this.id));
    } catch {
      // Discovery failed (no creds, network, upstream outage) — fall back to
      // the static seed so list/route keep working.
      return GEMINI_CATALOG.map((e) => fromCatalog(e, this.id));
    }
  }

  defaultModelId(capability: Capability): string | undefined {
    return GEMINI_DEFAULTS[capability];
  }

  validate(): Promise<void> {
    return validateBackend(this.backend);
  }

  generateText(opts: GenerateTextOptions): Promise<GenerateResult> {
    return geminiGenerateText({ ...opts, backend: this.backend });
  }

  analyzeMedia(opts: AnalyzeMediaOptions): Promise<GenerateResult> {
    return geminiAnalyzeMedia({ ...opts, backend: this.backend });
  }

  generateImage(opts: GenerateImageOptions): Promise<GenerateImageResult> {
    return geminiGenerateImage({ ...opts, backend: this.backend });
  }

  generateVideo(opts: GenerateVideoOptions): Promise<GenerateVideoResult> {
    return geminiGenerateVideo({ ...opts, backend: this.backend });
  }
}
