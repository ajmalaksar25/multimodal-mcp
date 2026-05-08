import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { detectVideoMimeType } from "../lib/video.js";
import { defaultModelFor, findModel } from "../models/registry.js";
import { analyzeVideo } from "../providers/gemini.js";

const DEFAULT_PROMPT =
  "Describe this video. Cover: (1) the scenes in order with rough timestamps in [MM:SS] format at scene boundaries, (2) any visible text or on-screen graphics, (3) what is being said (transcribe key audio), (4) the main subject(s) and activity, (5) notable visual details or unusual elements. End with a one-paragraph summary.";

export const analyzeVideoConfig = {
  title: "Analyze Video",
  description:
    "Describe or analyze a local video file (mp4, mov, webm, mpeg, avi, wmv, flv, 3gp) via Gemini. Files <=18 MB are sent inline; larger files are uploaded via the Gemini Files API and polled until ACTIVE (timeout 15 min — videos transcode/index slowly). Default prompt produces a scene-by-scene description with timestamps + summary.",
  inputSchema: {
    video: z
      .string()
      .min(1)
      .describe(
        "Absolute path to a local video file. Supported: mp4, mov, webm, mpeg, avi, wmv, flv, 3gp.",
      ),
    prompt: z
      .string()
      .optional()
      .describe(
        "Instruction for the model. Defaults to a scene-by-scene description + summary prompt.",
      ),
    model: z
      .string()
      .optional()
      .describe("Model id. Defaults to a cheap video-capable model."),
    mime_type: z
      .string()
      .optional()
      .describe(
        "Override extension-based mime type detection (e.g. 'video/mp4').",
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
    title: "Analyze Video",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

export interface AnalyzeVideoArgs {
  video: string;
  prompt?: string;
  model?: string;
  mime_type?: string;
  temperature?: number;
  max_output_tokens?: number;
}

export async function handleAnalyzeVideo(args: AnalyzeVideoArgs) {
  try {
    const filePath = isAbsolute(args.video) ? args.video : resolve(args.video);
    if (!existsSync(filePath)) {
      return errorResult(`Video file not found: ${filePath}`);
    }

    const mimeType = args.mime_type ?? detectVideoMimeType(filePath);
    if (!mimeType) {
      return errorResult(
        "Could not detect video mime type from extension. Supported: mp4, mov, webm, mpeg, avi, wmv, flv, 3gp. Pass mime_type explicitly to override.",
      );
    }

    const modelId = args.model ?? defaultModelFor("video_understanding")?.id;
    if (!modelId) {
      return errorResult("No video-capable model available in registry.");
    }
    const entry = findModel(modelId);
    if (entry && entry.provider !== "gemini") {
      return errorResult(
        `Model ${modelId} is provider ${entry.provider}; only gemini is supported in M0.`,
      );
    }

    const result = await analyzeVideo({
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
      `analyze_video failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}
