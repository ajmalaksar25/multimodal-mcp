import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type GenerateContentResponse,
  GoogleGenAI,
  type Part,
} from "@google/genai";
import { INLINE_AUDIO_THRESHOLD_BYTES } from "../lib/audio.js";
import { env, requireGeminiKey, requireVertexConfig } from "../lib/env.js";
import { INLINE_IMAGE_THRESHOLD_BYTES } from "../lib/image.js";
import {
  INLINE_VIDEO_THRESHOLD_BYTES,
  VIDEO_PROCESSING_TIMEOUT_MS,
} from "../lib/video.js";

// Both backends use the same @google/genai SDK; only client construction
// differs (AI Studio uses an API key, Vertex uses project/location + ADC).
export type Backend = "gemini" | "vertex";

export function defaultBackend(): Backend {
  return env.MULTIMODAL_GOOGLE_BACKEND === "vertex" ? "vertex" : "gemini";
}

const _clients: Partial<Record<Backend, GoogleGenAI>> = {};

function buildClient(backend: Backend): GoogleGenAI {
  if (backend === "vertex") {
    const { project, location } = requireVertexConfig();
    return new GoogleGenAI({ vertexai: true, project, location });
  }
  return new GoogleGenAI({ apiKey: requireGeminiKey() });
}

export function getClient(backend: Backend = defaultBackend()): GoogleGenAI {
  const existing = _clients[backend];
  if (existing) return existing;
  const client = buildClient(backend);
  _clients[backend] = client;
  return client;
}

// Lightweight auth/connectivity check: lists one model. Throws if credentials
// are missing or rejected — used by `setup`/`login`/`doctor` to verify access
// without spending tokens.
export async function validateBackend(backend?: Backend): Promise<void> {
  const client = getClient(backend);
  await client.models.list({ config: { pageSize: 1 } });
}

// Test seam: inject a fake client for a backend (or reset with null).
export function setClient(backend: Backend, client: GoogleGenAI | null): void {
  if (client) {
    _clients[backend] = client;
  } else {
    delete _clients[backend];
  }
}

export interface GenerateTextOptions {
  model: string;
  prompt: string;
  system?: string;
  temperature?: number;
  maxOutputTokens?: number;
  backend?: Backend;
}

export interface GenerateResult {
  text: string;
  model: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}

const RETRYABLE_CODES = new Set([429, 500, 503]);

// Only transient server errors are retryable; 400/401/403/404 throw immediately.
function isRetryable(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown; message?: string };
  const code =
    typeof e?.status === "number"
      ? e.status
      : typeof e?.code === "number"
        ? e.code
        : undefined;
  if (code !== undefined) return RETRYABLE_CODES.has(code);
  const msg = e?.message ?? String(err);
  return (
    /"code"\s*:\s*(429|500|503)\b/.test(msg) ||
    /\b(UNAVAILABLE|RESOURCE_EXHAUSTED|INTERNAL)\b/.test(msg) ||
    /overloaded/i.test(msg)
  );
}

// Retry transient overloads (503 UNAVAILABLE / 429 / 500) with exponential
// backoff + jitter — Gemini's serving capacity 503s are usually momentary.
async function withRetry<T>(fn: () => Promise<T>, retries = 3): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= retries || !isRetryable(err)) throw err;
      const delayMs = 400 * 2 ** attempt + Math.floor(Math.random() * 250);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export async function generateText(
  opts: GenerateTextOptions,
): Promise<GenerateResult> {
  const client = getClient(opts.backend);
  const response = await withRetry(() =>
    client.models.generateContent({
      model: opts.model,
      contents: opts.prompt,
      config: {
        systemInstruction: opts.system,
        temperature: opts.temperature,
        maxOutputTokens: opts.maxOutputTokens,
      },
    }),
  );
  return shapeResult(response, opts.model);
}

export interface AnalyzeMediaOptions {
  model: string;
  filePath: string;
  mimeType: string;
  prompt: string;
  inlineThresholdBytes?: number;
  processingTimeoutMs?: number;
  temperature?: number;
  maxOutputTokens?: number;
  backend?: Backend;
}

const DEFAULT_PROCESSING_TIMEOUT_MS = 5 * 60_000;

async function buildMediaPart(opts: AnalyzeMediaOptions): Promise<Part> {
  const client = getClient(opts.backend);
  const stats = await stat(opts.filePath);
  const threshold = opts.inlineThresholdBytes ?? INLINE_AUDIO_THRESHOLD_BYTES;
  const timeoutMs = opts.processingTimeoutMs ?? DEFAULT_PROCESSING_TIMEOUT_MS;

  if (stats.size <= threshold) {
    const bytes = await readFile(opts.filePath);
    return {
      inlineData: {
        data: bytes.toString("base64"),
        mimeType: opts.mimeType,
      },
    };
  }

  let uploaded = await client.files.upload({
    file: opts.filePath,
    config: { mimeType: opts.mimeType },
  });
  const start = Date.now();
  while (uploaded.state === "PROCESSING") {
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `Files API processing timed out after ${Math.round(timeoutMs / 1000)}s (file: ${uploaded.name}).`,
      );
    }
    await new Promise((r) => setTimeout(r, 2000));
    if (!uploaded.name) {
      throw new Error("Uploaded file has no name; cannot poll for state.");
    }
    uploaded = await client.files.get({ name: uploaded.name });
  }
  if (uploaded.state !== "ACTIVE") {
    throw new Error(
      `Files API upload did not become ACTIVE; final state: ${uploaded.state ?? "unknown"}.`,
    );
  }
  return {
    fileData: {
      fileUri: uploaded.uri,
      mimeType: opts.mimeType,
    },
  };
}

async function generateContentWithMedia(
  opts: AnalyzeMediaOptions,
): Promise<GenerateResult> {
  const client = getClient(opts.backend);
  const mediaPart = await buildMediaPart(opts);
  const response = await withRetry(() =>
    client.models.generateContent({
      model: opts.model,
      contents: [
        {
          role: "user",
          parts: [mediaPart, { text: opts.prompt }],
        },
      ],
      config: {
        temperature: opts.temperature,
        maxOutputTokens: opts.maxOutputTokens,
      },
    }),
  );
  return shapeResult(response, opts.model);
}

export async function analyzeAudio(
  opts: AnalyzeMediaOptions,
): Promise<GenerateResult> {
  return generateContentWithMedia({
    ...opts,
    inlineThresholdBytes:
      opts.inlineThresholdBytes ?? INLINE_AUDIO_THRESHOLD_BYTES,
  });
}

export async function analyzeImage(
  opts: AnalyzeMediaOptions,
): Promise<GenerateResult> {
  return generateContentWithMedia({
    ...opts,
    inlineThresholdBytes:
      opts.inlineThresholdBytes ?? INLINE_IMAGE_THRESHOLD_BYTES,
  });
}

export async function analyzeVideo(
  opts: AnalyzeMediaOptions,
): Promise<GenerateResult> {
  return generateContentWithMedia({
    ...opts,
    inlineThresholdBytes:
      opts.inlineThresholdBytes ?? INLINE_VIDEO_THRESHOLD_BYTES,
    processingTimeoutMs:
      opts.processingTimeoutMs ?? VIDEO_PROCESSING_TIMEOUT_MS,
  });
}

export interface GenerateImageOptions {
  model: string;
  prompt: string;
  outputDir: string;
  filenameFn: (mimeType: string, index: number) => string;
  temperature?: number;
  backend?: Backend;
  inputImages?: Array<{ data: string; mimeType: string }>;
  aspectRatio?: string;
  imageSize?: string;
}

export interface GenerateImageResult {
  model: string;
  files: Array<{ path: string; mimeType: string; bytes: number }>;
  text?: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}

export async function generateImage(
  opts: GenerateImageOptions,
): Promise<GenerateImageResult> {
  const client = getClient(opts.backend);

  // With reference images, send them as inline parts before the prompt
  // (image-to-image / editing / composition); otherwise a plain text prompt.
  const contents =
    opts.inputImages && opts.inputImages.length > 0
      ? [
          {
            role: "user",
            parts: [
              ...opts.inputImages.map((img) => ({
                inlineData: { data: img.data, mimeType: img.mimeType },
              })),
              { text: opts.prompt },
            ],
          },
        ]
      : opts.prompt;

  const imageConfig =
    opts.aspectRatio || opts.imageSize
      ? { aspectRatio: opts.aspectRatio, imageSize: opts.imageSize }
      : undefined;

  const response = await withRetry(() =>
    client.models.generateContent({
      model: opts.model,
      contents,
      config: {
        temperature: opts.temperature,
        responseModalities: ["IMAGE", "TEXT"],
        imageConfig,
      },
    }),
  );

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const files: GenerateImageResult["files"] = [];
  const texts: string[] = [];
  let imageIndex = 0;

  for (const part of parts) {
    if (part.inlineData?.data && part.inlineData?.mimeType) {
      const buf = Buffer.from(part.inlineData.data, "base64");
      const filename = opts.filenameFn(part.inlineData.mimeType, imageIndex);
      const filePath = join(opts.outputDir, filename);
      await writeFile(filePath, buf);
      files.push({
        path: filePath,
        mimeType: part.inlineData.mimeType,
        bytes: buf.length,
      });
      imageIndex++;
    } else if (typeof part.text === "string") {
      texts.push(part.text);
    }
  }

  const usage = response.usageMetadata
    ? {
        promptTokens: response.usageMetadata.promptTokenCount,
        completionTokens: response.usageMetadata.candidatesTokenCount,
      }
    : undefined;

  return {
    model: opts.model,
    files,
    text: texts.length > 0 ? texts.join("\n") : undefined,
    usage,
  };
}

function shapeResult(
  response: GenerateContentResponse,
  model: string,
): GenerateResult {
  const text = response.text ?? "";
  const usage = response.usageMetadata
    ? {
        promptTokens: response.usageMetadata.promptTokenCount,
        completionTokens: response.usageMetadata.candidatesTokenCount,
      }
    : undefined;
  return { text, model, usage };
}
