import { z } from "zod";
import { detectVideoMimeType } from "../lib/video.js";
import { analyzeVideo } from "../providers/gemini.js";
import { backendInput, type MediaAnalysisArgs, runMediaAnalysis } from "./shared.js";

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
    title: "Analyze Video",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

export interface AnalyzeVideoArgs extends MediaAnalysisArgs {
  video: string;
}

export async function handleAnalyzeVideo(args: AnalyzeVideoArgs) {
  return runMediaAnalysis(args.video, args, {
    toolName: "analyze_video",
    mediaNoun: "video",
    capability: "video_understanding",
    supportedHint: "mp4, mov, webm, mpeg, avi, wmv, flv, 3gp",
    detectMime: detectVideoMimeType,
    analyze: analyzeVideo,
    defaultPrompt: DEFAULT_PROMPT,
  });
}
