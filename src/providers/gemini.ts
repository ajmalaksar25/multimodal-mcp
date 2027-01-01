import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  File,
  GenerateContentResponse,
  GoogleGenAI,
  Model,
  Part,
  VideoMetadata,
} from "@google/genai";
import {
  type Backend,
  defaultBackend,
  requireGeminiKey,
  requireVertexConfig,
} from "../lib/env.js";
import { errorMessage } from "../lib/errors.js";
import { INLINE_BYTES, toBase64 } from "../lib/media.js";
import { pollUntil } from "../lib/poll.js";
import { maybeBilled, wasCutOff } from "./billing.js";
import type {
  AnalyzeMediaOptions,
  GenerateImageOptions,
  GenerateImageResult,
  GenerateResult,
  GenerateTextOptions,
  GenerateVideoOptions,
  GenerateVideoResult,
  TokenUsage,
  VideoClip,
} from "./types.js";

const _clients: Partial<Record<Backend, GoogleGenAI>> = {};

async function buildClient(backend: Backend): Promise<GoogleGenAI> {
  const { GoogleGenAI } = await import("@google/genai");
  if (backend === "vertex") {
    const { project, location } = requireVertexConfig();
    return new GoogleGenAI({ vertexai: true, project, location });
  }
  // Explicit, because GOOGLE_GENAI_USE_VERTEXAI in the environment would
  // otherwise send this backend's calls to Vertex AI.
  // v1beta, because v1 leaves out the preview models and Gemini Omni.
  return new GoogleGenAI({
    vertexai: false,
    apiKey: requireGeminiKey(),
    apiVersion: "v1beta",
  });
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

export async function validateBackend(backend?: Backend): Promise<void> {
  const client = await getClient(backend);
  await client.models.list({ config: { pageSize: 1 } });
}

export async function listRawModels(backend?: Backend): Promise<Model[]> {
  const client = await getClient(backend);
  const pager = await withRetry(() =>
    client.models.list({ config: { pageSize: 100 } }),
  );
  const models: Model[] = [];
  for await (const m of pager) models.push(m);
  return models;
}

export function setClient(backend: Backend, client: GoogleGenAI | null): void {
  if (client) {
    _clients[backend] = client;
  } else {
    delete _clients[backend];
  }
}

const RETRYABLE_CODES = new Set([429, 500, 503]);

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

const paidOnce = <T>(call: Promise<T>): Promise<T> =>
  maybeBilled(call, wasCutOff);

const paidWithRetry = <T>(fn: () => Promise<T>): Promise<T> =>
  paidOnce(withRetry(fn));

type Backended<T> = T & { backend?: Backend };

export async function generateText(
  opts: Backended<GenerateTextOptions>,
): Promise<GenerateResult> {
  const client = await getClient(opts.backend);
  const response = await paidWithRetry(() =>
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

async function upload(
  client: GoogleGenAI,
  file: Blob,
  mimeType: string,
): Promise<File & { name: string }> {
  // A Blob, not the path: given a path the SDK puts the file name in an HTTP
  // header, which fails for any name outside Latin-1.
  const uploaded = await client.files.upload({ file, config: { mimeType } });
  const { name } = uploaded;
  if (!name) throw new Error("The uploaded file has no name.");
  return { ...uploaded, name };
}

async function waitUntilActive(
  client: GoogleGenAI,
  uploaded: File & { name: string },
  timeoutMs: number,
): Promise<string | undefined> {
  const { name } = uploaded;
  const { state, uri } = await pollUntil<File>(
    uploaded,
    () => withRetry(() => client.files.get({ name })),
    (file) => file.state !== "PROCESSING",
    { intervalMs: 2000, timeoutMs, label: `Files API processing of ${name}` },
  );
  if (state !== "ACTIVE") {
    throw new Error(
      `Files API upload did not become ACTIVE; final state: ${state ?? "unknown"}.`,
    );
  }
  return uri;
}

function clipMetadata(clip?: VideoClip): VideoMetadata | undefined {
  if (!clip) return undefined;
  const offset = (sec?: number) => (sec === undefined ? undefined : `${sec}s`);
  return {
    startOffset: offset(clip.startSec),
    endOffset: offset(clip.endSec),
    fps: clip.fps,
  };
}

export async function analyzeMedia(
  opts: Backended<AnalyzeMediaOptions>,
): Promise<GenerateResult> {
  const client = await getClient(opts.backend);
  const timeoutMs = opts.processingTimeoutMs ?? DEFAULT_PROCESSING_TIMEOUT_MS;
  const threshold = opts.inlineThresholdBytes ?? INLINE_BYTES;
  const uploadedNames: string[] = [];
  try {
    const parts: Part[] = [];
    const videoMetadata = clipMetadata(opts.clip);
    let inlineBytes = 0;
    for (const { filePath, mimeType, data } of [opts, ...(opts.more ?? [])]) {
      if (!data) {
        parts.push({
          fileData: { fileUri: filePath, mimeType },
          videoMetadata,
        });
        continue;
      }
      if (inlineBytes + data.size > threshold) {
        const uploaded = await upload(client, data, mimeType);
        uploadedNames.push(uploaded.name);
        const fileUri = await waitUntilActive(client, uploaded, timeoutMs);
        parts.push({ fileData: { fileUri, mimeType }, videoMetadata });
        continue;
      }
      inlineBytes += data.size;
      parts.push({
        inlineData: { data: await toBase64(data), mimeType },
        videoMetadata,
      });
    }
    parts.push({ text: opts.prompt });

    const response = await paidWithRetry(() =>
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
    for (const name of uploadedNames) {
      await client.files.delete({ name }).catch(() => {});
    }
  }
}

export async function generateImage(
  opts: Backended<GenerateImageOptions>,
): Promise<GenerateImageResult> {
  const client = await getClient(opts.backend);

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

  const response = await paidWithRetry(() =>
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
      await maybeBilled(writeFile(filePath, buf));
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
  // Thinking tokens are billed as output but counted separately by the API.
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

type VideoCall = Backended<GenerateVideoOptions> & { pollIntervalMs?: number };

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
  const interaction = await paidOnce(
    client.interactions.create(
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
    ),
  );

  const video = interaction.output_video;
  const files: GenerateVideoResult["files"] = [];
  if (video?.data || video?.uri) {
    const mimeType = video.mime_type ?? "video/mp4";
    const path = join(opts.outputDir, opts.filenameFn(mimeType, 0));
    const bytes = await saveClip(
      path,
      video.data
        ? writeFile(path, Buffer.from(video.data, "base64"))
        : downloadWhenReady(client, video.uri ?? "", path, opts, timeoutMs),
    );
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
      videoTokens:
        u?.output_tokens_by_modality?.find((d) => d.modality === "video")
          ?.tokens ?? (files.length === 0 ? 0 : undefined),
      videoCount: files.length,
      videoSeconds: opts.durationSec,
    },
  };
}

const saveClip = (path: string, written: Promise<void>): Promise<number> =>
  maybeBilled(written.then(async () => (await stat(path)).size));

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
    throw new Error(
      `The clip was made but not downloaded (Google keeps ${name} for 48 hours): ${errorMessage(error)}`,
      { cause: error },
    );
  }
}

async function veoVideo(opts: VideoCall): Promise<GenerateVideoResult> {
  const client = await getClient(opts.backend);
  const first = opts.inputImages?.[0];
  const image = first
    ? { imageBytes: first.data, mimeType: first.mimeType }
    : undefined;

  let operation = await paidWithRetry(() =>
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

  operation = await maybeBilled(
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
    if (!video.videoBytes && !video.uri) continue;
    const bytes = await saveClip(
      filePath,
      video.videoBytes
        ? writeFile(filePath, Buffer.from(video.videoBytes, "base64"))
        : client.files.download({ file: video, downloadPath: filePath }),
    );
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
        opts.durationSec != null || files.length === 0
          ? (opts.durationSec ?? 0) * files.length
          : undefined,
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
