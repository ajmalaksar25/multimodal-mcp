import { openAsBlob } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  GenerateContentResponse,
  GoogleGenAI,
  Model,
  Part,
} from "@google/genai";
import { INLINE_AUDIO_THRESHOLD_BYTES } from "../lib/audio.js";
import { env, requireGeminiKey, requireVertexConfig } from "../lib/env.js";
import { isUrl } from "../lib/paths.js";
import { pollUntil } from "../lib/poll.js";
import {
  type AnalyzeMediaOptions,
  type GenerateImageOptions,
  type GenerateImageResult,
  type GenerateResult,
  type GenerateTextOptions,
  type GenerateVideoOptions,
  type GenerateVideoResult,
  MaybeBilledError,
  type TokenUsage,
} from "./types.js";

// Both Google providers use the same @google/genai SDK; only client
// construction differs (AI Studio uses an API key, Vertex uses project/location
// + ADC). `Backend` is the internal selector that picks which client to build.
export type Backend = "gemini" | "vertex";

export function defaultBackend(): Backend {
  return env.MULTIMODAL_GOOGLE_BACKEND === "vertex" ? "vertex" : "gemini";
}

const _clients: Partial<Record<Backend, GoogleGenAI>> = {};

// The SDK is loaded on first use: every agent session keeps a copy of this
// server, and most never call a model.
async function buildClient(backend: Backend): Promise<GoogleGenAI> {
  const { GoogleGenAI } = await import("@google/genai");
  if (backend === "vertex") {
    const { project, location } = requireVertexConfig();
    return new GoogleGenAI({ vertexai: true, project, location });
  }
  // Explicit, because GOOGLE_GENAI_USE_VERTEXAI in the environment would
  // otherwise send this backend's calls to Vertex AI.
  return new GoogleGenAI({ vertexai: false, apiKey: requireGeminiKey() });
}

export async function getClient(
  backend: Backend = defaultBackend(),
): Promise<GoogleGenAI> {
  const existing = _clients[backend];
  if (existing) return existing;
  const client = await buildClient(backend);
  _clients[backend] = client;
  return client;
}

// Lightweight auth/connectivity check: lists one model. Throws if credentials
// are missing or rejected — used by `setup`/`login`/`doctor` to verify access
// without spending tokens.
export async function validateBackend(backend?: Backend): Promise<void> {
  const client = await getClient(backend);
  await client.models.list({ config: { pageSize: 1 } });
}

// Live model discovery for a backend. Iterates the SDK pager across pages.
export async function listRawModels(backend?: Backend): Promise<Model[]> {
  const client = await getClient(backend);
  const pager = await withRetry(() =>
    client.models.list({ config: { pageSize: 100 } }),
  );
  const models: Model[] = [];
  for await (const m of pager) models.push(m);
  return models;
}

// Test seam: inject a fake client for a backend (or reset with null).
export function setClient(backend: Backend, client: GoogleGenAI | null): void {
  if (client) {
    _clients[backend] = client;
  } else {
    delete _clients[backend];
  }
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

type Backended<T> = T & { backend?: Backend };

export async function generateText(
  opts: Backended<GenerateTextOptions>,
): Promise<GenerateResult> {
  const client = await getClient(opts.backend);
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

const DEFAULT_PROCESSING_TIMEOUT_MS = 5 * 60_000;

// Uploads a file and waits until Google has processed it. Its name goes into
// `uploads` for the caller to delete: nothing refers to it after the answer, and
// it would otherwise stay in the account (and its storage quota) for 48 hours.
async function uploadFile(
  client: GoogleGenAI,
  filePath: string,
  mimeType: string,
  timeoutMs: number,
  uploads: string[],
): Promise<Part> {
  // A Blob, not the path: given a path the SDK puts the file name in an HTTP
  // header, which fails for any name outside Latin-1.
  let uploaded = await client.files.upload({
    file: await openAsBlob(filePath),
    config: { mimeType },
  });
  const name = uploaded.name;
  if (name) uploads.push(name);
  const start = Date.now();
  while (uploaded.state === "PROCESSING") {
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `Files API processing timed out after ${Math.round(timeoutMs / 1000)}s (file: ${name}).`,
      );
    }
    await new Promise((r) => setTimeout(r, 2000));
    if (!name) {
      throw new Error("Uploaded file has no name; cannot poll for state.");
    }
    uploaded = await withRetry(() => client.files.get({ name }));
  }
  if (uploaded.state !== "ACTIVE") {
    throw new Error(
      `Files API upload did not become ACTIVE; final state: ${uploaded.state ?? "unknown"}.`,
    );
  }
  return { fileData: { fileUri: uploaded.uri, mimeType } };
}

// One media-understanding entrypoint for image/audio/video; callers pass the
// per-media inline threshold and processing timeout via opts.
export async function analyzeMedia(
  opts: Backended<AnalyzeMediaOptions>,
): Promise<GenerateResult> {
  const client = await getClient(opts.backend);
  const timeoutMs = opts.processingTimeoutMs ?? DEFAULT_PROCESSING_TIMEOUT_MS;
  const threshold = opts.inlineThresholdBytes ?? INLINE_AUDIO_THRESHOLD_BYTES;
  const uploads: string[] = [];
  try {
    const parts: Part[] = [];
    let inlineBytes = 0; // the limit is on the request, so it is shared
    for (const { filePath, mimeType } of [opts, ...(opts.more ?? [])]) {
      // Google fetches URLs itself; nothing is downloaded here.
      if (isUrl(filePath)) {
        parts.push({ fileData: { fileUri: filePath, mimeType } });
        continue;
      }
      const { size } = await stat(filePath);
      if (inlineBytes + size > threshold) {
        parts.push(
          await uploadFile(client, filePath, mimeType, timeoutMs, uploads),
        );
        continue;
      }
      inlineBytes += size;
      const bytes = await readFile(filePath);
      parts.push({
        inlineData: { data: bytes.toString("base64"), mimeType },
      });
    }
    parts.push({ text: opts.prompt });

    const response = await withRetry(() =>
      client.models.generateContent({
        model: opts.model,
        contents: [{ role: "user", parts }],
        config: {
          temperature: opts.temperature,
          maxOutputTokens: opts.maxOutputTokens,
        },
      }),
    );
    return shapeResult(response, opts.model);
  } finally {
    for (const name of uploads) {
      await client.files.delete({ name }).catch(() => {});
    }
  }
}

export async function generateImage(
  opts: Backended<GenerateImageOptions>,
): Promise<GenerateImageResult> {
  const client = await getClient(opts.backend);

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
    // Interim drafts and reasoning, not the result (and drafts aren't billed).
    if (part.thought) continue;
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

  return {
    model: opts.model,
    files,
    text: texts.length > 0 ? texts.join("\n") : undefined,
    usage: shapeUsage(response),
  };
}

function shapeUsage(response: GenerateContentResponse): TokenUsage | undefined {
  const u = response.usageMetadata;
  if (!u) return undefined;
  // Thinking tokens are billed as output but counted separately by the API,
  // which leaves out counts that are zero.
  let completionTokens: number | undefined;
  if (u.candidatesTokenCount != null || u.thoughtsTokenCount != null) {
    completionTokens =
      (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
  } else if (u.totalTokenCount != null && u.promptTokenCount != null) {
    completionTokens = u.totalTokenCount - u.promptTokenCount;
  }
  return {
    promptTokens: u.promptTokenCount,
    completionTokens,
    thoughtsTokens: u.thoughtsTokenCount,
    cachedTokens: u.cachedContentTokenCount,
    imageTokens: u.candidatesTokensDetails?.find((d) => d.modality === "IMAGE")
      ?.tokenCount,
  };
}

const VIDEO_GEN_TIMEOUT_MS = 10 * 60_000;
const VIDEO_POLL_INTERVAL_MS = 10_000;

// For work on a clip that Google has started on: a failure may still be billed.
async function onceSubmitted<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw new MaybeBilledError(
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }
}

type VideoCall = Backended<GenerateVideoOptions> & { pollIntervalMs?: number };

// Blocks the single tool call to completion (like the Files API path) and
// returns file paths — the same ergonomics as generateImage.
export function generateVideo(opts: VideoCall): Promise<GenerateVideoResult> {
  return /omni/.test(opts.model) ? omniVideo(opts) : veoVideo(opts);
}

// Gemini Omni answers in one call and leaves the clip in the Files API, because
// an answer can't carry more than 4 MB.
// https://aistudio.google.com/docs/omni
async function omniVideo(opts: VideoCall): Promise<GenerateVideoResult> {
  const unsupported = [
    opts.negativePrompt && "negative_prompt (say it in the prompt instead)",
    opts.generateAudio === false && "generate_audio: false (it adds sound)",
    opts.n != null && opts.n > 1 && "n (call once per clip)",
  ].filter(Boolean);
  if (unsupported.length > 0) {
    throw new Error(`${opts.model} doesn't take ${unsupported.join(", ")}.`);
  }
  const client = await getClient(opts.backend);
  const timeoutMs = opts.processingTimeoutMs ?? VIDEO_GEN_TIMEOUT_MS;
  // Not retried: a request that failed late may have made, and billed, a clip.
  const interaction = await client.interactions
    .create(
      {
        model: opts.model,
        input: opts.inputImages?.length
          ? [
              ...opts.inputImages.map((img) => ({
                type: "image" as const,
                data: img.data,
                mime_type: img.mimeType,
              })),
              { type: "text" as const, text: opts.prompt },
            ]
          : opts.prompt,
        response_format: {
          type: "video",
          delivery: "uri",
          aspect_ratio: opts.aspectRatio,
          resolution: opts.resolution?.toLowerCase(),
          duration:
            opts.durationSec != null ? `${opts.durationSec}s` : undefined,
        },
      },
      { timeout: timeoutMs, maxRetries: 0 },
    )
    .catch((error) => {
      // Google may finish a clip that was not waited for.
      if (/timed out/i.test(String(error?.message))) {
        throw new MaybeBilledError(error.message, { cause: error });
      }
      throw error;
    });

  const video = interaction.output_video;
  const files: GenerateVideoResult["files"] = [];
  if (video?.data || video?.uri) {
    const mimeType = video.mime_type ?? "video/mp4";
    const path = join(opts.outputDir, opts.filenameFn(mimeType, 0));
    if (video.data) {
      await writeFile(path, Buffer.from(video.data, "base64"));
    } else {
      await downloadWhenReady(client, video.uri ?? "", path, opts, timeoutMs);
    }
    const bytes = (await stat(path)).size;
    files.push({ path, mimeType, bytes, durationSec: opts.durationSec });
  }

  const u = interaction.usage;
  const output = (u?.total_output_tokens ?? 0) + (u?.total_thought_tokens ?? 0);
  return {
    model: opts.model,
    status: "complete",
    files,
    text: interaction.output_text || undefined,
    usage: {
      promptTokens: u?.total_input_tokens,
      completionTokens: output || undefined,
      thoughtsTokens: u?.total_thought_tokens,
      videoTokens: u?.output_tokens_by_modality?.find(
        (d) => d.modality === "video",
      )?.tokens,
      videoCount: files.length,
      videoSeconds: opts.durationSec,
    },
  };
}

// The clip is paid for by now, so every failure says where it still is.
async function downloadWhenReady(
  client: GoogleGenAI,
  uri: string,
  downloadPath: string,
  opts: VideoCall,
  timeoutMs: number,
): Promise<void> {
  const name = /files\/[A-Za-z0-9_-]+/.exec(uri)?.[0];
  if (!name) throw new Error(`The clip is at an unexpected address: ${uri}`);
  try {
    const get = () => withRetry(() => client.files.get({ name }));
    const file = await pollUntil(
      await get(),
      get,
      (f) => f.state !== "PROCESSING",
      {
        intervalMs: opts.pollIntervalMs ?? 5000,
        timeoutMs,
        label: `Video processing (${opts.model})`,
      },
    );
    if (file.state === "FAILED") throw new Error("Google could not process it");
    await client.files.download({ file: name, downloadPath });
  } catch (error) {
    throw new MaybeBilledError(
      `The clip was made but not downloaded (Google keeps ${name} for 48 hours): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

// Veo is a long-running operation: submit → poll until done → download.
async function veoVideo(opts: VideoCall): Promise<GenerateVideoResult> {
  const client = await getClient(opts.backend);
  const first = opts.inputImages?.[0];
  const image = first
    ? { imageBytes: first.data, mimeType: first.mimeType }
    : undefined;

  let operation = await withRetry(() =>
    client.models.generateVideos({
      model: opts.model,
      prompt: opts.prompt,
      image,
      config: {
        numberOfVideos: opts.n,
        durationSeconds: opts.durationSec,
        aspectRatio: opts.aspectRatio,
        resolution: opts.resolution,
        negativePrompt: opts.negativePrompt,
        generateAudio: opts.generateAudio,
      },
    }),
  );

  operation = await onceSubmitted(
    pollUntil(
      operation,
      (op) => client.operations.getVideosOperation({ operation: op }),
      (op) => op.done === true,
      {
        intervalMs: opts.pollIntervalMs ?? VIDEO_POLL_INTERVAL_MS,
        timeoutMs: opts.processingTimeoutMs ?? VIDEO_GEN_TIMEOUT_MS,
        label: `Video generation (${opts.model})`,
      },
    ),
  );

  if (operation.error) {
    throw new Error(
      `Video generation failed: ${JSON.stringify(operation.error)}`,
    );
  }

  const generated = operation.response?.generatedVideos ?? [];
  const files: GenerateVideoResult["files"] = [];
  for (const [i, gv] of generated.entries()) {
    const video = gv.video;
    if (!video) continue;
    const mimeType = video.mimeType ?? "video/mp4";
    const filePath = join(opts.outputDir, opts.filenameFn(mimeType, i));
    if (video.videoBytes) {
      await writeFile(filePath, Buffer.from(video.videoBytes, "base64"));
    } else if (video.uri) {
      // The result is a short-lived download URL; the SDK adds auth.
      await onceSubmitted(
        client.files.download({ file: video, downloadPath: filePath }),
      );
    } else {
      continue;
    }
    const bytes = (await stat(filePath)).size;
    files.push({
      path: filePath,
      mimeType,
      bytes,
      durationSec: opts.durationSec,
    });
  }

  return {
    model: opts.model,
    status: "complete",
    files,
    usage: {
      videoCount: files.length,
      videoSeconds:
        opts.durationSec != null ? opts.durationSec * files.length : undefined,
    },
  };
}

function shapeResult(
  response: GenerateContentResponse,
  model: string,
): GenerateResult {
  const text = response.text ?? "";
  const noTextReason = text
    ? undefined
    : (response.promptFeedback?.blockReason ??
      response.candidates?.[0]?.finishReason ??
      "no reason given");
  return { text, model, noTextReason, usage: shapeUsage(response) };
}
