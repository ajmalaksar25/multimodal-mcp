import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openaiBaseUrl, requireOpenAIKey } from "../lib/env.js";
import { toBase64 } from "../lib/media.js";
import {
  type Capability,
  newestPricedFirst,
  type ProviderModel,
} from "../models/model.js";
import { maybeBilled, wasCutOff } from "./billing.js";
import { ChatApi, type ChatResponse, chatResult } from "./chatApi.js";
import type {
  AnalyzeMediaOptions,
  GenerateImageOptions,
  GenerateImageResult,
  GenerateResult,
  GenerateTextOptions,
  ListedModel,
  Provider,
} from "./types.js";

interface CatalogEntry {
  id: string;
  displayName?: string;
  description?: string;
  capabilities?: Capability[];
  costTier?: ProviderModel["costTier"];
  contextWindow?: number;
  price?: ProviderModel["price"];
}

const GPT_IMAGE_2_PRICE: ProviderModel["price"] = {
  per1MInput: 5,
  per1MImageInput: 8,
  per1MImageOutput: 30,
  source: "overlay",
};

// Prices: USD, Standard tier, read 2026-12-26 from
// https://developers.openai.com/api/docs/pricing.
const OPENAI_CATALOG: CatalogEntry[] = [
  {
    id: "gpt-6-luna",
    displayName: "GPT-6 Luna",
    description:
      "Cheap reasoning model for text and images. Doesn't take a temperature.",
    capabilities: ["text", "image_understanding"],
    costTier: "cheap",
    price: {
      per1MInput: 0.1,
      per1MCachedInput: 0.01,
      per1MOutput: 0.5,
      upToInputTokens: 272_000,
      source: "overlay",
    },
  },
  {
    id: "gpt-4o-mini",
    displayName: "GPT-4o mini",
    description: "OpenAI shuts it down on 2027-01-14; use gpt-6-luna.",
    capabilities: ["text", "image_understanding"],
    costTier: "cheap",
    contextWindow: 128_000,
    price: {
      per1MInput: 0.15,
      per1MCachedInput: 0.075,
      per1MOutput: 0.6,
      source: "overlay",
    },
  },
  {
    id: "gpt-image-2.6-flare",
    displayName: "GPT Image 2.6 Flare",
    description: "Fast image generation and editing, for quick iterations.",
    capabilities: ["image_generation"],
    costTier: "paid",
    price: GPT_IMAGE_2_PRICE,
  },
  {
    id: "gpt-image-2.6-sunburst",
    displayName: "GPT Image 2.6 Sunburst",
    description: "Image generation and precise edits with fine detail.",
    capabilities: ["image_generation"],
    costTier: "paid",
    price: GPT_IMAGE_2_PRICE,
  },
];

const CATALOG_BY_ID = new Map(OPENAI_CATALOG.map((e) => [e.id, e]));

const CHAT_FAMILIES = [/^gpt-([\d.]+)-luna$/, /^gpt-([\d.]+)o?-mini$/];
const DEFAULT_FAMILIES: Partial<Record<Capability, RegExp[]>> = {
  text: CHAT_FAMILIES,
  image_understanding: CHAT_FAMILIES,
  image_generation: [/^gpt-image-([\d.]+)-flare$/, /^gpt-image-([\d.]+)$/],
};

// OpenAI's model list has no capability field, so infer from the id.
function inferCapabilities(id: string): Capability[] {
  const s = id.toLowerCase();
  if (/embedding/.test(s)) return ["embedding"];
  if (/gpt-image|dall-e/.test(s)) return ["image_generation"];
  if (/sora|whisper|tts|realtime|moderation|transcribe|audio/.test(s))
    return [];
  if (/^(gpt-|o\d|chatgpt|omni)/.test(s)) {
    return ["text", "image_understanding"];
  }
  return ["text"];
}

function toModel(id: string): ProviderModel {
  const undatedId = id.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  const overlay = CATALOG_BY_ID.get(undatedId);
  return {
    id,
    provider: "openai",
    displayName: (overlay?.id === id && overlay.displayName) || id,
    description: overlay?.description,
    capabilities: overlay?.capabilities ?? inferCapabilities(id),
    contextWindow: overlay?.contextWindow,
    costTier:
      overlay?.costTier ?? (/^gpt-image-/.test(id) ? "paid" : undefined),
    price:
      overlay?.price ??
      (/^gpt-image-2(\D|$)/.test(id) ? GPT_IMAGE_2_PRICE : undefined),
  };
}

function outputMime(format?: string): string {
  if (format === "jpeg" || format === "jpg") return "image/jpeg";
  if (format === "webp") return "image/webp";
  return "image/png";
}

export class OpenAIProvider implements Provider {
  readonly id = "openai";

  private readonly api = new ChatApi({
    name: "OpenAI",
    baseUrl: openaiBaseUrl,
    key: requireOpenAIKey,
    retries: 3,
  });

  async discoverModels(): Promise<ListedModel[]> {
    const res = await this.api.json<{ data?: Array<{ id: string }> }>(
      "/models",
      {
        method: "GET",
      },
    );
    return (res.data ?? []).filter((m) => m.id).map(({ id }) => ({ id }));
  }

  describeModel({ id }: ListedModel): ProviderModel {
    return toModel(id);
  }

  bundledModels(): ProviderModel[] {
    return OPENAI_CATALOG.map((e) => toModel(e.id));
  }

  defaultModel(
    capability: Capability,
    models: ProviderModel[],
  ): ProviderModel | undefined {
    return newestPricedFirst(DEFAULT_FAMILIES[capability] ?? [], models);
  }

  async validate(): Promise<void> {
    await this.api.json("/models", { method: "GET" });
  }

  async generateText(opts: GenerateTextOptions): Promise<GenerateResult> {
    const messages = [
      ...(opts.system ? [{ role: "system", content: opts.system }] : []),
      { role: "user", content: opts.prompt },
    ];
    const json = await this.api.postJson<ChatResponse>("/chat/completions", {
      model: opts.model,
      messages,
      temperature: opts.temperature,
      max_completion_tokens: opts.maxOutputTokens,
    });
    return chatResult(json, opts.model);
  }

  async analyzeMedia(opts: AnalyzeMediaOptions): Promise<GenerateResult> {
    const images: object[] = [];
    for (const { filePath, mimeType, data } of [opts, ...(opts.more ?? [])]) {
      const url = data
        ? `data:${mimeType};base64,${await toBase64(data)}`
        : filePath;
      images.push({ type: "image_url", image_url: { url } });
    }
    const json = await this.api.postJson<ChatResponse>("/chat/completions", {
      model: opts.model,
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: opts.prompt }, ...images],
        },
      ],
      temperature: opts.temperature,
      max_completion_tokens: opts.maxOutputTokens,
    });
    return chatResult(json, opts.model);
  }

  async generateImage(
    opts: GenerateImageOptions,
  ): Promise<GenerateImageResult> {
    const json =
      opts.inputImages && opts.inputImages.length > 0
        ? await this.editImage(opts)
        : await this.api.postJson<ImageResponse>("/images/generations", {
            model: opts.model,
            prompt: opts.prompt,
            n: opts.n,
            size: opts.size,
            quality: opts.quality,
            background: opts.background,
            output_format: opts.outputFormat,
          });
    return maybeBilled(this.writeImages(json, opts));
  }

  private editImage(opts: GenerateImageOptions): Promise<ImageResponse> {
    const form = new FormData();
    form.append("model", opts.model);
    form.append("prompt", opts.prompt);
    if (opts.n != null) form.append("n", String(opts.n));
    if (opts.size) form.append("size", opts.size);
    if (opts.quality) form.append("quality", opts.quality);
    if (opts.background) form.append("background", opts.background);
    if (opts.outputFormat) form.append("output_format", opts.outputFormat);
    for (const [i, img] of (opts.inputImages ?? []).entries()) {
      form.append(
        "image[]",
        new Blob([Buffer.from(img.data, "base64")], { type: img.mimeType }),
        `image-${i}.${extFor(img.mimeType)}`,
      );
    }
    if (opts.mask) {
      form.append(
        "mask",
        new Blob([Buffer.from(opts.mask.data, "base64")], {
          type: opts.mask.mimeType,
        }),
        `mask.${extFor(opts.mask.mimeType)}`,
      );
    }
    const request = this.api.json<ImageResponse>("/images/edits", {
      method: "POST",
      body: form,
    });
    return maybeBilled(request, wasCutOff);
  }

  private async writeImages(
    json: ImageResponse,
    opts: GenerateImageOptions,
  ): Promise<GenerateImageResult> {
    const mime = outputMime(opts.outputFormat);
    const files: GenerateImageResult["files"] = [];
    let i = 0;
    for (const item of json.data ?? []) {
      if (!item.b64_json) continue;
      const buf = Buffer.from(item.b64_json, "base64");
      const path = join(opts.outputDir, opts.filenameFn(mime, i));
      await writeFile(path, buf);
      files.push({ path, mimeType: mime, bytes: buf.length });
      i++;
    }
    return {
      model: opts.model,
      files,
      usage: json.usage
        ? {
            promptTokens: json.usage.input_tokens,
            completionTokens: json.usage.output_tokens,
            imageInputTokens: json.usage.input_tokens_details?.image_tokens,
            imageTokens:
              json.usage.output_tokens_details?.image_tokens ??
              json.usage.output_tokens,
          }
        : undefined,
    };
  }
}

function extFor(mimeType: string): string {
  if (mimeType.includes("jpeg")) return "jpg";
  if (mimeType.includes("webp")) return "webp";
  return "png";
}

interface ImageResponse {
  data?: Array<{ b64_json?: string }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { image_tokens?: number };
    output_tokens_details?: { image_tokens?: number };
  };
}
