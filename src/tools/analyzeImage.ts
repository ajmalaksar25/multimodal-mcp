import { z } from "zod";
import { detectImageMimeType } from "../lib/image.js";
import { analyzeImage } from "../providers/gemini.js";
import { backendInput, type MediaAnalysisArgs, runMediaAnalysis } from "./shared.js";

const DEFAULT_PROMPT =
  "Describe this image in detail. Cover: (1) the main subject(s), (2) any visible text (transcribe verbatim if legible), (3) the setting and context, (4) notable details, layout, or unusual elements, (5) anything that would matter to someone using this for design, debugging, or analysis. Be specific.";

export const analyzeImageConfig = {
  title: "Analyze Image",
  description:
    "Describe or analyze a local image file (jpg, png, webp, gif, heic, heif) via Gemini. Files <=18 MB are sent inline; larger files are uploaded through the Gemini Files API and polled until ACTIVE before generation. Default prompt produces a thorough description; override prompt for OCR, design critique, screenshot debugging, etc.",
  inputSchema: {
    image: z
      .string()
      .min(1)
      .describe(
        "Absolute path to a local image file. Supported: jpg, png, webp, gif, heic, heif.",
      ),
    prompt: z
      .string()
      .optional()
      .describe(
        "Instruction for the model. Defaults to a thorough-description prompt.",
      ),
    model: z
      .string()
      .optional()
      .describe("Model id. Defaults to a cheap image-capable model."),
    mime_type: z
      .string()
      .optional()
      .describe(
        "Override extension-based mime type detection (e.g. 'image/png').",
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
    title: "Analyze Image",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

export interface AnalyzeImageArgs extends MediaAnalysisArgs {
  image: string;
}

export async function handleAnalyzeImage(args: AnalyzeImageArgs) {
  return runMediaAnalysis(args.image, args, {
    toolName: "analyze_image",
    mediaNoun: "image",
    capability: "image_understanding",
    supportedHint: "jpg, png, webp, gif, heic, heif",
    detectMime: detectImageMimeType,
    analyze: analyzeImage,
    defaultPrompt: DEFAULT_PROMPT,
  });
}
