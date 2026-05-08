import { readFile, stat } from "node:fs/promises";
import { GoogleGenAI } from "@google/genai";
import { requireGeminiKey } from "../lib/env.js";
import { INLINE_AUDIO_THRESHOLD_BYTES } from "../lib/audio.js";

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

export interface AnalyzeAudioOptions {
  model: string;
  filePath: string;
  mimeType: string;
  prompt: string;
  inlineThresholdBytes?: number;
  temperature?: number;
  maxOutputTokens?: number;
}

export async function analyzeAudio(
  opts: AnalyzeAudioOptions,
): Promise<GenerateResult> {
  const client = getGeminiClient();
  const stats = await stat(opts.filePath);
  const threshold = opts.inlineThresholdBytes ?? INLINE_AUDIO_THRESHOLD_BYTES;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let audioPart: any;
  if (stats.size <= threshold) {
    const bytes = await readFile(opts.filePath);
    audioPart = {
      inlineData: {
        data: bytes.toString("base64"),
        mimeType: opts.mimeType,
      },
    };
  } else {
    let uploaded = await client.files.upload({
      file: opts.filePath,
      config: { mimeType: opts.mimeType },
    });
    const start = Date.now();
    while (uploaded.state === "PROCESSING") {
      if (Date.now() - start > 5 * 60_000) {
        throw new Error(
          `Files API processing timed out after 5 minutes (file: ${uploaded.name}).`,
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
    audioPart = {
      fileData: {
        fileUri: uploaded.uri,
        mimeType: opts.mimeType,
      },
    };
  }

  const response = await client.models.generateContent({
    model: opts.model,
    contents: [
      {
        role: "user",
        parts: [audioPart, { text: opts.prompt }],
      },
    ],
    config: {
      temperature: opts.temperature,
      maxOutputTokens: opts.maxOutputTokens,
    },
  });
  return shapeResult(response, opts.model);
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
