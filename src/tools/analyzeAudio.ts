import { z } from "zod";
import { detectAudioMimeType } from "../lib/audio.js";
import { analyzeAudio } from "../providers/gemini.js";
import { backendInput, type MediaAnalysisArgs, runMediaAnalysis } from "./shared.js";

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
    backend: backendInput,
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

export interface AnalyzeAudioArgs extends MediaAnalysisArgs {
  audio: string;
}

export async function handleAnalyzeAudio(args: AnalyzeAudioArgs) {
  return runMediaAnalysis(args.audio, args, {
    toolName: "analyze_audio",
    mediaNoun: "audio",
    capability: "audio_understanding",
    supportedHint: "mp3, ogg, wav, flac, aiff, aac, m4a",
    detectMime: detectAudioMimeType,
    analyze: analyzeAudio,
    defaultPrompt: DEFAULT_PROMPT,
  });
}
