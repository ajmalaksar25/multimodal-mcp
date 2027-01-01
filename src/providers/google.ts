import type { Backend } from "../lib/env.js";
import {
  type Capability,
  type ModelPrice,
  newestPricedFirst,
  type ProviderModel,
} from "../models/model.js";
import {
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

// Token and image prices: USD, paid Standard tier, read 2027-01-01 from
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
  },
  {
    id: "gemini-helium",
    displayName: "Gemini Helium",
    description: "Strong and fast, for complex everyday tasks.",
    capabilities: UNDERSTANDING,
    costTier: "paid",
    contextWindow: 1_000_000,
    price: {
      per1MInput: 1.5,
      per1MCachedInput: 0.075,
      per1MOutput: 7.5,
      vertexRegionalRate: 1.1,
      source: "overlay",
    },
  },
  {
    id: "gemini-4-hydrogen",
    displayName: "Gemini 4 Hydrogen",
    description: "Fast, for everyday coding and agent work.",
    capabilities: UNDERSTANDING,
    costTier: "paid",
    contextWindow: 1_000_000,
    price: {
      per1MInput: 1.5,
      per1MCachedInput: 0.075,
      per1MOutput: 7.5,
      vertexRegionalRate: 1.1,
      source: "overlay",
    },
  },
  {
    id: "gemini-4-neon",
    displayName: "Gemini 4 Neon",
    description: "Close to the strongest, and faster.",
    capabilities: UNDERSTANDING,
    costTier: "paid",
    contextWindow: 1_000_000,
    price: {
      per1MInput: 3,
      per1MCachedInput: 0.15,
      per1MOutput: 15,
      vertexRegionalRate: 1.1,
      source: "overlay",
    },
  },
  {
    id: "gemini-4-carbon",
    displayName: "Gemini 4 Carbon",
    description: "Google's strongest reasoning model.",
    capabilities: UNDERSTANDING,
    costTier: "paid",
    contextWindow: 1_000_000,
    price: {
      per1MInput: 4,
      per1MCachedInput: 0.2,
      per1MOutput: 20,
      vertexRegionalRate: 1.1,
      source: "overlay",
    },
  },
  {
    id: "gemini-3.6-flash",
    displayName: "Gemini 3.6 Flash",
    description: "The generation before gemini-3.8-flash, at the same price.",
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
      perImage: 0.134,
      perImage4K: 0.24,
      source: "overlay",
    },
  },
  {
    id: "gemini-nano-banana-3",
    displayName: "Gemini Nano Banana 3",
    description:
      "Image generation and edits up to 4K; paid tier. Requires confirm_paid: true.",
    capabilities: ["image_generation"],
    costTier: "paid",
    price: {
      per1MInput: 1.5,
      per1MCachedInput: 0.15,
      per1MOutput: 7.5,
      per1MImageOutput: 30,
      perImage: 0.0336,
      perImage2K: 0.0504,
      perImage4K: 0.113,
      source: "overlay",
    },
  },
  {
    id: "gemini-nano-banana-2.1",
    displayName: "Gemini Nano Banana 2.1",
    description:
      "Image generation and edits up to 4K; paid tier. Requires confirm_paid: true.",
    capabilities: ["image_generation"],
    costTier: "paid",
    price: {
      per1MInput: 1.5,
      per1MCachedInput: 0.15,
      per1MOutput: 7.5,
      per1MImageOutput: 30,
      perImage: 0.0336,
      perImage2K: 0.0504,
      perImage4K: 0.113,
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

// Retired ids that AI Studio still accepts, but serves with the replacement.
const REPLACED_BY: Record<string, string> = {
  "gemini-2.5-flash": "gemini-3.5-flash-lite",
  "gemini-2.5-pro": "gemini-3.8-flash",
  "gemini-omni-1.1-flash": "gemini-omni-1.2-flash",
};

function catalogEntry(id: string): CatalogEntry | undefined {
  return CATALOG_BY_ID.get(REPLACED_BY[id] ?? id);
}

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
    /^veo-([\d.]+)-fast-generate/,
  ],
};

const SUPPORTED_ACTIONS =
  /^(generateContent|embedContent|predict|predictLongRunning)$/;

const NOT_FOR_ANSWERS =
  /-live(-|$)|-live-|transcribe|deep-research|antigravity|computer-use|genie|-decision-/;

// Gemini's `supportedActions` doesn't say what a model generates, so capabilities
// are inferred from the id/displayName.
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
  return NOT_FOR_ANSWERS.test(id) ? [] : UNDERSTANDING;
}

export class GoogleProvider implements Provider {
  constructor(
    readonly id: string,
    private readonly backend: Backend,
  ) {}

  async discoverModels(): Promise<ListedModel[]> {
    return (await listRawModels(this.backend))
      .filter(
        ({ supportedActions: calls }) =>
          !calls?.length || calls.some((c) => SUPPORTED_ACTIONS.test(c)),
      )
      .map((m) => ({
        id: (m.name ?? "").replace(/^(publishers\/google\/)?models\//, ""),
        displayName: m.displayName,
        description: m.description,
        contextWindow: m.inputTokenLimit,
      }))
      .filter((m) => m.id);
  }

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
      price: overlay?.price,
    };
  }

  bundledModels(): ProviderModel[] {
    return GEMINI_CATALOG.map((e) => this.describeModel(e));
  }

  defaultModel(
    capability: Capability,
    models: ProviderModel[],
  ): ProviderModel | undefined {
    return newestPricedFirst(DEFAULT_FAMILIES[capability] ?? [], models);
  }

  knownModel(id: string): ProviderModel | undefined {
    return catalogEntry(id) && this.describeModel({ id });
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
