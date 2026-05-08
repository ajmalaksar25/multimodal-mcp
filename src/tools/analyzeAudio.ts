import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { detectAudioMimeType } from "../lib/audio.js";
import { defaultModelFor, findModel } from "../models/registry.js";
import { analyzeAudio } from "../providers/gemini.js";

const DEFAULT_PROMPT =
  "Transcribe this audio verbatim. If multiple speakers are present, label them as Speaker 1, Speaker 2, etc. Insert [HH:MM:SS] timestamps at sentence boundaries. After the transcript, add a one-paragraph summary.";

export const analyzeAudioConfig = {
  title: "Analyze Audio",
  description:
    "Transcribe or analyze a local audio file (mp3, ogg, wav, flac, aiff, aac, m4a) via Gemini. Files <=18 MB are sent inline; larger files are uploaded via the Gemini Files API and polled until ACTIVE before generation. Default prompt produces a timestamped transcript + summary.",
  inputSchema: {
    audio: z
      .string()
      .min(1)
      .describe(
        "Absolute path to a local audio file. Supported: mp3, ogg, wav, flac, aiff, aac, m4a.",
      ),
    prompt: z
      .string()
      .optional()
      .describe(
        "Instruction for the model. Defaults to a verbatim transcription + summary prompt.",
      ),
    model: z
      .string()
      .optional()
      .describe("Model id. Defaults to a cheap audio-capable model."),
    mime_type: z
      .string()
      .optional()
      .describe(
        "Override extension-based mime type detection (e.g. 'audio/mpeg').",
      ),
    temperature: z.number().min(0).max(2).optional(),
    max_output_tokens: z.number().int().positive().optional(),
  },
  outputSchema: {
    text: z.string(),
    model: z.string(),
    mime_type: z.string(),
    file_path: z.string(),
    usage: z
      .object({
        promptTokens: z.number().optional(),
        completionTokens: z.number().optional(),
      })
      .optional(),
  },
  annotations: {
    title: "Analyze Audio",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

export interface AnalyzeAudioArgs {
  audio: string;
  prompt?: string;
  model?: string;
  mime_type?: string;
  temperature?: number;
  max_output_tokens?: number;
}

export async function handleAnalyzeAudio(args: AnalyzeAudioArgs) {
  try {
    const filePath = isAbsolute(args.audio) ? args.audio : resolve(args.audio);
    if (!existsSync(filePath)) {
      return errorResult(`Audio file not found: ${filePath}`);
    }

    const mimeType = args.mime_type ?? detectAudioMimeType(filePath);
    if (!mimeType) {
      return errorResult(
        "Could not detect audio mime type from extension. Supported: mp3, ogg, wav, flac, aiff, aac, m4a. Pass mime_type explicitly to override.",
      );
    }

    const modelId = args.model ?? defaultModelFor("audio_understanding")?.id;
    if (!modelId) {
      return errorResult("No audio-capable model available in registry.");
    }
    const entry = findModel(modelId);
    if (entry && entry.provider !== "gemini") {
      return errorResult(
        `Model ${modelId} is provider ${entry.provider}; only gemini is supported in M0.`,
      );
    }

    const result = await analyzeAudio({
      model: modelId,
      filePath,
      mimeType,
      prompt: args.prompt ?? DEFAULT_PROMPT,
      temperature: args.temperature,
      maxOutputTokens: args.max_output_tokens,
    });

    const output = {
      text: result.text,
      model: result.model,
      mime_type: mimeType,
      file_path: filePath,
      usage: result.usage,
    };

    return {
      content: [{ type: "text" as const, text: result.text }],
      structuredContent: output,
    };
  } catch (error) {
    return errorResult(
      `analyze_audio failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}
