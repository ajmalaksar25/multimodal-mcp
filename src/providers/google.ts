import {
  type Capability,
  type ModelPrice,
  newestOf,
  type ProviderModel,
} from "../models/model.js";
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
  ListedModel,
  Provider,
} from "./types.js";

// Thin overlay + static fallback for Google models. The live `models.list` API
// returns cards and token limits but NOT pricing, and only a coarse action
// list — so this table supplies prices, cost tiers, and capability corrections
// for the handful of models whose id doesn't reveal what they do (e.g.
// "nano-banana-pro-preview"). It is intentionally small: a maintained price
// overlay, not a model registry. It is also what is offered while Google can't
// be asked (or in offline mode).
//
// Token and image prices: USD, paid Standard tier, read 2026-12-26 from
// https://ai.google.dev/gemini-api/docs/pricing (Vertex AI:
// https://cloud.google.com/vertex-ai/generative-ai/pricing). Every model here
// charges one input rate for text, images, video and audio, and none has a
// long-prompt tier it can reach.
interface CatalogEntry {
  id: string;
  displayName?: string;
  description?: string;
  capabilities?: Capability[];
  costTier?: ProviderModel["costTier"];
  contextWindow?: number;
  price?: ModelPrice;
  // Prices that apply until a date, in place of the ones in `price`.
  introductory?: { until: string; price: Partial<ModelPrice> };
}

const UNDERSTANDING: Capability[] = [
  "text",
  "image_understanding",
  "video_understanding",
  "audio_understanding",
];

const GEMINI_CATALOG: CatalogEntry[] = [
  {
    id: "gemini-3.5-flash-lite",
    displayName: "Gemini 3.5 Flash-Lite",
    description: "Fast, cheap multimodal default.",
    capabilities: UNDERSTANDING,
    costTier: "cheap",
    contextWindow: 1_000_000,
    price: {
      per1MInput: 0.3,
      per1MCachedInput: 0.03,
      per1MOutput: 2.5,
      vertexRegionalRate: 1.1,
      source: "overlay",
    },
  },
  {
    id: "gemini-3.8-flash",
    displayName: "Gemini 3.8 Flash",
    description: "Higher quality reasoning.",
    capabilities: UNDERSTANDING,
    costTier: "paid",
    contextWindow: 1_000_000,
    price: {
      per1MInput: 1.5,
      per1MCachedInput: 0.15,
      per1MOutput: 7.5,
      vertexRegionalRate: 1.1,
      source: "overlay",
    },
    introductory: {
      until: "2027-01-01T00:00:00Z",
      price: { per1MInput: 0.75, per1MCachedInput: 0.075, per1MOutput: 3.75 },
    },
  },
  {
    id: "gemini-3.1-flash-lite-image",
    displayName: "Gemini 3.1 Flash-Lite Image (Nano Banana 2 Lite)",
    description:
      "Default image-generation model; cheap, fast text-to-image and edits at 1K. On Vertex AI it is served only from the global location.",
    capabilities: ["image_generation"],
    costTier: "cheap",
    price: {
      per1MInput: 0.25,
      per1MOutput: 1.5,
      per1MImageOutput: 30,
      perImage: 0.0336,
      source: "overlay",
    },
  },
  {
    id: "gemini-2.5-flash-image",
    displayName: "Gemini 2.5 Flash Image (Nano Banana)",
    description:
      "Google shuts it down on 2027-03-15; use gemini-3.1-flash-lite-image.",
    capabilities: ["image_generation"],
    costTier: "cheap",
    price: {
      per1MInput: 0.3,
      per1MOutput: 2.5,
      per1MImageOutput: 30,
      perImage: 0.039,
      source: "overlay",
    },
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
    id: "gemini-3-pro-image",
    displayName: "Gemini 3 Pro Image (Nano Banana Pro)",
    description:
      "Gemini 3 Pro image generation; paid tier. Requires confirm_paid: true.",
    capabilities: ["image_generation"],
    costTier: "paid",
    price: {
      per1MInput: 2,
      per1MOutput: 12,
      per1MImageOutput: 120,
      perImage: 0.134, // 1K and 2K
      perImage4K: 0.24,
      source: "overlay",
    },
  },
  {
    id: "gemini-omni-1.2-flash",
    displayName: "Gemini Omni 1.2 Flash",
    description:
      "Video with sound from text or images, 3 to 15 s, up to 4K; paid. 720p costs about $0.07 per second. Requires confirm_paid: true.",
    capabilities: ["video_generation"],
    costTier: "paid",
    price: {
      per1MInput: 1.5,
      per1MOutput: 9,
      per1MVideoOutput: 12,
      source: "overlay",
    },
  },
];

const CATALOG_BY_ID = new Map(GEMINI_CATALOG.map((e) => [e.id, e]));

// Retired ids that AI Studio still accepts, but serves with (and bills as) the
// replacement. Vertex AI rejects them.
const REPLACED_BY: Record<string, string> = {
  "gemini-2.5-flash": "gemini-3.5-flash-lite",
  "gemini-2.5-pro": "gemini-3.8-flash",
  "gemini-omni-1.1-flash": "gemini-omni-1.2-flash",
};

function catalogEntry(id: string): CatalogEntry | undefined {
  return CATALOG_BY_ID.get(REPLACED_BY[id] ?? id);
}

// The price that applies today.
function currentPrice(entry?: CatalogEntry): ModelPrice | undefined {
  if (!entry?.price) return undefined;
  const intro = entry.introductory;
  return intro && Date.now() < Date.parse(intro.until)
    ? { ...entry.price, ...intro.price }
    : entry.price;
}

// The families a default is taken from, cheapest first (see newestOf). Used only
// when the caller names no model.
const FLASH = [/^gemini-([\d.]+)-flash-lite$/, /^gemini-([\d.]+)-flash$/];
const DEFAULT_FAMILIES: Partial<Record<Capability, RegExp[]>> = {
  text: FLASH,
  image_understanding: FLASH,
  video_understanding: FLASH,
  audio_understanding: FLASH,
  image_generation: [
    /^gemini-([\d.]+)-flash-lite-image$/,
    /^gemini-([\d.]+)-flash-image$/,
  ],
  video_generation: [
    /^gemini-omni-([\d.]+)-flash$/,
    /^veo-([\d.]+)-fast-generate/, // Vertex AI
  ],
};

// Calls this server can make. Google's list says which ones a model takes.
const CALLS = /^(generateContent|embedContent|predict|predictLongRunning)$/;

// Models that take generateContent for something other than an answer.
const NOT_FOR_ANSWERS =
  /-live(-|$)|-live-|transcribe|deep-research|antigravity|computer-use|genie|-decision-/;

// Gemini's `supportedActions` doesn't say what a model generates, so capabilities
// are inferred from the id/displayName with a small pattern map (not a per-model
// table). The card is always shown to the LLM, so a missed flag isn't fatal;
// the overlay corrects the few ids whose name hides their purpose.
function inferCapabilities(id: string, displayName?: string): Capability[] {
  const s = `${id} ${displayName ?? ""}`.toLowerCase();
  if (/embedding|gemini-embed/.test(s)) return ["embedding"];
  if (/imagen|\bimage\b|-image(-|$)|nano-banana/.test(s)) {
    return ["image_generation"];
  }
  if (/\bveo\b|-video(-|$)|gemini-omni/.test(s)) return ["video_generation"];
  if (/\btts\b|-tts(-|$)|text-to-speech|\blyria\b/.test(s)) {
    return ["audio_generation"];
  }
  if (NOT_FOR_ANSWERS.test(id)) return [];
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
    price: currentPrice(entry),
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

  async discoverModels(): Promise<ListedModel[]> {
    return (await listRawModels(this.backend))
      .filter(
        ({ supportedActions: calls }) =>
          !calls?.length || calls.some((c) => CALLS.test(c)),
      )
      .map((m) => ({
        id: (m.name ?? "").replace(/^(publishers\/google\/)?models\//, ""),
        displayName: m.displayName,
        description: m.description,
        contextWindow: m.inputTokenLimit,
      }))
      .filter((m) => m.id);
  }

  // The provider's own card, with the overlay (price, cost tier, capability
  // corrections) on top.
  describeModel(listed: ListedModel): ProviderModel {
    const { id, displayName } = listed;
    const overlay = catalogEntry(id);
    return {
      id,
      provider: this.id,
      displayName: displayName ?? overlay?.displayName ?? id,
      description: REPLACED_BY[id]
        ? `Retired: Google answers it with ${REPLACED_BY[id]}.`
        : (overlay?.description ?? listed.description),
      capabilities: overlay?.capabilities ?? inferCapabilities(id, displayName),
      contextWindow: listed.contextWindow ?? overlay?.contextWindow,
      costTier: overlay?.costTier,
      price: currentPrice(overlay),
    };
  }

  bundledModels(): ProviderModel[] {
    return GEMINI_CATALOG.map((e) => fromCatalog(e, this.id));
  }

  defaultModel(
    capability: Capability,
    models: ProviderModel[],
  ): ProviderModel | undefined {
    return newestOf(DEFAULT_FAMILIES[capability] ?? [], models);
  }

  knownModel(id: string): ProviderModel | undefined {
    const entry = catalogEntry(id);
    if (!entry) return undefined;
    const model = fromCatalog(entry, this.id);
    return entry.id === id ? model : { ...model, id, displayName: id };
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
