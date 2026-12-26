import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isOffline, openaiBaseUrl, requireOpenAIKey } from "../lib/env.js";
import { isUrl } from "../lib/paths.js";
import type { Capability, ProviderModel } from "../models/model.js";
import type {
  AnalyzeMediaOptions,
  GenerateImageOptions,
  GenerateImageResult,
  GenerateResult,
  GenerateTextOptions,
  Provider,
} from "./types.js";

// Thin overlay + static fallback for OpenAI: GET /v1/models returns neither
// pricing nor capabilities, so this table supplies prices, cost tiers, and
// capability corrections for the ids that matter, and doubles as the offline
// seed. Small and maintained — a price overlay, not a model registry. Prices
// are approximate (gpt-image bills per token; we estimate per image).
interface CatalogEntry {
  id: string;
  displayName?: string;
  description?: string;
  capabilities?: Capability[];
  costTier?: ProviderModel["costTier"];
  contextWindow?: number;
  price?: ProviderModel["price"];
}

const OPENAI_CATALOG: CatalogEntry[] = [
  {
    id: "gpt-4o-mini",
    displayName: "GPT-4o mini",
    description: "Cheap, fast multimodal chat + vision. Good default.",
    capabilities: ["text", "image_understanding"],
    costTier: "cheap",
    contextWindow: 128_000,
    price: { per1MInput: 0.15, per1MOutput: 0.6, source: "overlay" },
  },
  {
    id: "gpt-image-1",
    displayName: "GPT Image 1",
    description:
      "OpenAI image generation + editing (gpt-image). Token-billed; per-image cost is approximate.",
    capabilities: ["image_generation"],
    costTier: "paid",
    price: { perImage: 0.04, source: "overlay" },
  },
  {
    id: "gpt-image-1-mini",
    displayName: "GPT Image 1 Mini",
    description: "Cheaper OpenAI image generation + editing.",
    capabilities: ["image_generation"],
    costTier: "cheap",
    price: { perImage: 0.01, source: "overlay" },
  },
];

const CATALOG_BY_ID = new Map(OPENAI_CATALOG.map((e) => [e.id, e]));

// Curated default per capability (used only when the caller names no model).
const OPENAI_DEFAULTS: Partial<Record<Capability, string>> = {
  text: "gpt-4o-mini",
  image_understanding: "gpt-4o-mini",
  image_generation: "gpt-image-1",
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
  const overlay = CATALOG_BY_ID.get(id);
  return {
    id,
    provider: "openai",
    displayName: overlay?.displayName ?? id,
    description: overlay?.description,
    capabilities: overlay?.capabilities ?? inferCapabilities(id),
    contextWindow: overlay?.contextWindow,
    costTier: overlay?.costTier,
    price: overlay?.price,
  };
}

function outputMime(format?: string): string {
  if (format === "jpeg" || format === "jpg") return "image/jpeg";
  if (format === "webp") return "image/webp";
  return "image/png";
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

// Native OpenAI connector. Text + image analysis via chat/completions, image
// generation/editing via the Images API. Discovery is live GET /v1/models with
// the overlay layered on; falls back to the overlay when discovery fails.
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
      throw new Error(
        `OpenAI ${path} failed (${res.status}): ${(await res.text()).slice(0, 500)}`,
      );
    }
    return res.json() as Promise<T>;
  }

  private postJson<T>(path: string, body: unknown): Promise<T> {
    return this.json<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async listModels(): Promise<ProviderModel[]> {
    const fallback = () => OPENAI_CATALOG.map((e) => toModel(e.id));
    if (isOffline()) return fallback();
    try {
      const res = await this.json<{ data?: Array<{ id: string }> }>("/models", {
        method: "GET",
      });
      const models = (res.data ?? [])
        .map((m) => m.id)
        .filter(Boolean)
        .map((id) => toModel(id));
      return models.length > 0 ? models : fallback();
    } catch {
      return fallback();
    }
  }

  defaultModelId(capability: Capability): string | undefined {
    return OPENAI_DEFAULTS[capability];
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
    for (const { filePath, mimeType } of [opts, ...(opts.more ?? [])]) {
      // OpenAI fetches URLs itself; nothing is downloaded here.
      const url = isUrl(filePath)
        ? filePath
        : `data:${mimeType};base64,${(await readFile(filePath)).toString("base64")}`;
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
    return this.writeImages(json, opts);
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
    return this.json<ImageResponse>("/images/edits", {
      method: "POST",
      body: form,
    });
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
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface ImageResponse {
  data?: Array<{ b64_json?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
}
