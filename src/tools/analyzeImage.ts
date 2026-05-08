import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { detectImageMimeType } from "../lib/image.js";
import { defaultModelFor, findModel } from "../models/registry.js";
import { analyzeImage } from "../providers/gemini.js";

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

export interface AnalyzeImageArgs {
  image: string;
  prompt?: string;
  model?: string;
  mime_type?: string;
  temperature?: number;
  max_output_tokens?: number;
}

export async function handleAnalyzeImage(args: AnalyzeImageArgs) {
  try {
    const filePath = isAbsolute(args.image) ? args.image : resolve(args.image);
    if (!existsSync(filePath)) {
      return errorResult(`Image file not found: ${filePath}`);
    }

    const mimeType = args.mime_type ?? detectImageMimeType(filePath);
    if (!mimeType) {
      return errorResult(
        "Could not detect image mime type from extension. Supported: jpg, png, webp, gif, heic, heif. Pass mime_type explicitly to override.",
      );
    }

    const modelId = args.model ?? defaultModelFor("image_understanding")?.id;
    if (!modelId) {
      return errorResult("No image-capable model available in registry.");
    }
    const entry = findModel(modelId);
    if (entry && entry.provider !== "gemini") {
      return errorResult(
        `Model ${modelId} is provider ${entry.provider}; only gemini is supported in M0.`,
      );
    }

    const result = await analyzeImage({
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
      `analyze_image failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}
