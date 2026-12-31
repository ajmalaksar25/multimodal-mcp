import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openaiBaseUrl, requireOpenAIKey } from "../lib/env.js";
import { toBase64 } from "../lib/media.js";
import {
  type Capability,
  newestOf,
  type ProviderModel,
} from "../models/model.js";
import { maybeBilled, wasCutOff } from "./billing.js";
import type {
  AnalyzeMediaOptions,
  GenerateImageOptions,
  GenerateImageResult,
  GenerateResult,
  GenerateTextOptions,
  ListedModel,
  Provider,
} from "./types.js";

// Thin overlay + static fallback for OpenAI: GET /v1/models returns neither
// pricing nor capabilities, so this table supplies prices, cost tiers, and
// capability corrections for the ids that matter, and doubles as the offline
// seed. Small and maintained — a price overlay, not a model registry.
interface CatalogEntry {
  id: string;
  displayName?: string;
  description?: string;
  capabilities?: Capability[];
  costTier?: ProviderModel["costTier"];
  contextWindow?: number;
  price?: ProviderModel["price"];
}

// The same for GPT Image 2, 2.5 and 2.6.
const GPT_IMAGE_PRICE: ProviderModel["price"] = {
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
    price: GPT_IMAGE_PRICE,
  },
  {
    id: "gpt-image-2.6-sunburst",
    displayName: "GPT Image 2.6 Sunburst",
    description: "Image generation and precise edits with fine detail.",
    capabilities: ["image_generation"],
    costTier: "paid",
    price: GPT_IMAGE_PRICE,
  },
];

const CATALOG_BY_ID = new Map(OPENAI_CATALOG.map((e) => [e.id, e]));

// The families a default is taken from, cheapest first (see newestOf).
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
  if (/(^|[-_])sora/.test(s)) return ["video_generation"];
  // Speech/audio/moderation models aren't reachable through our tools yet.
  if (/whisper|tts|realtime|moderation|transcribe|audio/.test(s)) return [];
  // Current chat models are multimodal (text + vision).
  if (/^(gpt-|o\d|chatgpt|omni)/.test(s)) {
    return ["text", "image_understanding"];
  }
  return ["text"];
}

function toModel(id: string): ProviderModel {
  // A dated snapshot costs what its alias does.
  const overlay = CATALOG_BY_ID.get(id.replace(/-\d{4}-\d{2}-\d{2}$/, ""));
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
      (/^gpt-image-2(\D|$)/.test(id) ? GPT_IMAGE_PRICE : undefined),
  };
}

function outputMime(format?: string): string {
  if (format === "jpeg" || format === "jpg") return "image/jpeg";
  if (format === "webp") return "image/webp";
  return "image/png";
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

// Native OpenAI connector. Text + image analysis via chat/completions, image
// generation/editing via the Images API.
export class OpenAIProvider implements Provider {
  readonly id = "openai";

  private async fetchWithRetry(
    path: string,
    init: RequestInit,
    retries = 3,
  ): Promise<Response> {
    const url = `${openaiBaseUrl()}${path}`;
    const key = requireOpenAIKey();
    const headers = {
      Authorization: `Bearer ${key}`,
      ...(init.headers as Record<string, string> | undefined),
    };
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, { ...init, headers });
      if (res.ok || !RETRYABLE.has(res.status) || attempt >= retries)
        return res;
      await res.body?.cancel().catch(() => {});
      const delayMs = 400 * 2 ** attempt + Math.floor(Math.random() * 250);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  private async json<T>(path: string, init: RequestInit): Promise<T> {
    const res = await this.fetchWithRetry(path, init);
    if (!res.ok) {
      const reason = (await res.text()).slice(0, 500);
      throw Object.assign(
        new Error(`OpenAI ${path} failed (${res.status}): ${reason}`),
        { status: res.status },
      );
    }
    return res.json() as Promise<T>;
  }

  private postJson<T>(path: string, body: unknown): Promise<T> {
    const request = this.json<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return maybeBilled(request, wasCutOff);
  }

  async discoverModels(): Promise<ListedModel[]> {
    const res = await this.json<{ data?: Array<{ id: string }> }>("/models", {
      method: "GET",
    });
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
    return newestOf(DEFAULT_FAMILIES[capability] ?? [], models);
  }

  async validate(): Promise<void> {
    await this.json("/models", { method: "GET" });
  }

  async generateText(opts: GenerateTextOptions): Promise<GenerateResult> {
    const messages = [
      ...(opts.system ? [{ role: "system", content: opts.system }] : []),
      { role: "user", content: opts.prompt },
    ];
    const json = await this.postJson<ChatResponse>("/chat/completions", {
      model: opts.model,
      messages,
      temperature: opts.temperature,
      max_completion_tokens: opts.maxOutputTokens,
    });
    return this.shapeChat(json, opts.model);
  }

  async analyzeMedia(opts: AnalyzeMediaOptions): Promise<GenerateResult> {
    // Only image understanding (vision) is exposed for OpenAI; audio/video
    // aren't advertised as capabilities, so they never route here.
    const images: object[] = [];
    for (const { filePath, mimeType, data } of [opts, ...(opts.more ?? [])]) {
      // OpenAI fetches URLs itself; nothing is downloaded here.
      const url = data
        ? `data:${mimeType};base64,${await toBase64(data)}`
        : filePath;
      images.push({ type: "image_url", image_url: { url } });
    }
    const json = await this.postJson<ChatResponse>("/chat/completions", {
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
    return this.shapeChat(json, opts.model);
  }

  async generateImage(
    opts: GenerateImageOptions,
  ): Promise<GenerateImageResult> {
    const json =
      opts.inputImages && opts.inputImages.length > 0
        ? await this.editImage(opts)
        : await this.postJson<ImageResponse>("/images/generations", {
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
    const request = this.json<ImageResponse>("/images/edits", {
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

  private shapeChat(json: ChatResponse, model: string): GenerateResult {
    const choice = json.choices?.[0];
    const text = choice?.message?.content ?? "";
    return {
      text,
      model,
      noTextReason: text
        ? undefined
        : (choice?.message?.refusal ??
          choice?.finish_reason ??
          "no reason given"),
      usage: json.usage
        ? {
            promptTokens: json.usage.prompt_tokens,
            completionTokens: json.usage.completion_tokens,
            cachedTokens: json.usage.prompt_tokens_details?.cached_tokens,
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

interface ChatResponse {
  choices?: Array<{
    message?: { content?: string | null; refusal?: string | null };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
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
