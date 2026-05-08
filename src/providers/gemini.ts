import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GoogleGenAI } from "@google/genai";
import { requireGeminiKey } from "../lib/env.js";
import { INLINE_AUDIO_THRESHOLD_BYTES } from "../lib/audio.js";
import { INLINE_IMAGE_THRESHOLD_BYTES } from "../lib/image.js";
import {
  INLINE_VIDEO_THRESHOLD_BYTES,
  VIDEO_PROCESSING_TIMEOUT_MS,
} from "../lib/video.js";

let _client: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  if (!_client) {
    _client = new GoogleGenAI({ apiKey: requireGeminiKey() });
  }
  return _client;
}

export interface GenerateTextOptions {
  model: string;
  prompt: string;
  system?: string;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface GenerateResult {
  text: string;
  model: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}

export async function generateText(
  opts: GenerateTextOptions,
): Promise<GenerateResult> {
  const client = getGeminiClient();
  const response = await client.models.generateContent({
    model: opts.model,
    contents: opts.prompt,
    config: {
      systemInstruction: opts.system,
      temperature: opts.temperature,
      maxOutputTokens: opts.maxOutputTokens,
    },
  });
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
}

const DEFAULT_PROCESSING_TIMEOUT_MS = 5 * 60_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function buildMediaPart(opts: AnalyzeMediaOptions): Promise<any> {
  const client = getGeminiClient();
  const stats = await stat(opts.filePath);
  const threshold = opts.inlineThresholdBytes ?? INLINE_AUDIO_THRESHOLD_BYTES;
  const timeoutMs =
    opts.processingTimeoutMs ?? DEFAULT_PROCESSING_TIMEOUT_MS;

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
  const client = getGeminiClient();
  const mediaPart = await buildMediaPart(opts);
  const response = await client.models.generateContent({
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
  });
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

// Backwards-compat alias for the old type name.
export type AnalyzeAudioOptions = AnalyzeMediaOptions;

export interface GenerateImageOptions {
  model: string;
  prompt: string;
  outputDir: string;
  filenameFn: (mimeType: string, index: number) => string;
  temperature?: number;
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
  const client = getGeminiClient();
  const response = await client.models.generateContent({
    model: opts.model,
    contents: opts.prompt,
    config: {
      temperature: opts.temperature,
      responseModalities: ["IMAGE", "TEXT"],
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const candidates = (response as any).candidates ?? [];
  const parts = candidates[0]?.content?.parts ?? [];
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

  const usageMetadata = (response as { usageMetadata?: unknown })
    .usageMetadata as
    | {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
      }
    | undefined;
  const usage = usageMetadata
    ? {
        promptTokens: usageMetadata.promptTokenCount,
        completionTokens: usageMetadata.candidatesTokenCount,
      }
    : undefined;

  return {
    model: opts.model,
    files,
    text: texts.length > 0 ? texts.join("\n") : undefined,
    usage,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function shapeResult(response: any, model: string): GenerateResult {
  const text = response.text ?? "";
  const usage = response.usageMetadata
    ? {
        promptTokens: response.usageMetadata.promptTokenCount,
        completionTokens: response.usageMetadata.candidatesTokenCount,
      }
    : undefined;
  return { text, model, usage };
}
