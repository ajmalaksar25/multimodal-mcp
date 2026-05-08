import { z } from "zod";
import {
  extensionFromMime,
  resolveOutputDir,
  timestampedFilename,
} from "../lib/output.js";
import { defaultModelFor, findModel } from "../models/registry.js";
import { generateImage } from "../providers/gemini.js";

export const generateImageConfig = {
  title: "Generate Image",
  description:
    "Generate one or more images from a text prompt via Gemini multimodal output (Nano Banana family). Saves PNG/JPEG/WebP files to disk and returns the paths. Default model is the cheap gemini-2.5-flash-image; paid models (nano-banana-pro-preview, gemini-3-pro-image-preview) require confirm_paid: true.",
  inputSchema: {
    prompt: z
      .string()
      .min(1)
      .describe(
        "Text prompt describing the image. Be specific about subject, composition, style, lighting.",
      ),
    model: z
      .string()
      .optional()
      .describe(
        "Model id. Defaults to gemini-2.5-flash-image. Paid options: nano-banana-pro-preview, gemini-3-pro-image-preview.",
      ),
    output_dir: z
      .string()
      .optional()
      .describe(
        "Directory to save generated images. Defaults to <package>/.multimodal-mcp/images. Relative paths resolve against cwd.",
      ),
    confirm_paid: z
      .boolean()
      .optional()
      .describe(
        "Required (true) when invoking a model in the 'paid' cost tier. Refuses paid calls otherwise.",
      ),
    temperature: z.number().min(0).max(2).optional(),
  },
  outputSchema: {
    files: z.array(
      z.object({
        path: z.string(),
        mimeType: z.string(),
        bytes: z.number(),
      }),
    ),
    model: z.string(),
    text: z.string().optional(),
    usage: z
      .object({
        promptTokens: z.number().optional(),
        completionTokens: z.number().optional(),
      })
      .optional(),
  },
  annotations: {
    title: "Generate Image",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
};

export interface GenerateImageArgs {
  prompt: string;
  model?: string;
  output_dir?: string;
  confirm_paid?: boolean;
  temperature?: number;
}

export async function handleGenerateImage(args: GenerateImageArgs) {
  try {
    const modelId = args.model ?? defaultModelFor("image_generation")?.id;
    if (!modelId) {
      return errorResult("No image-generation model available in registry.");
    }
    const entry = findModel(modelId);
    if (entry && entry.provider !== "gemini") {
      return errorResult(
        `Model ${modelId} is provider ${entry.provider}; only gemini is supported in M3.`,
      );
    }
    if (entry?.costTier === "paid" && args.confirm_paid !== true) {
      return errorResult(
        `Model ${modelId} is in the 'paid' cost tier. Re-call with confirm_paid: true to proceed.`,
      );
    }

    const outputDir = await resolveOutputDir(args.output_dir, "images");

    const result = await generateImage({
      model: modelId,
      prompt: args.prompt,
      outputDir,
      filenameFn: (mimeType, index) =>
        timestampedFilename(extensionFromMime(mimeType), index),
      temperature: args.temperature,
    });

    if (result.files.length === 0) {
      return errorResult(
        `Model ${modelId} returned no image data. Response text: ${result.text ?? "(none)"}`,
      );
    }

    const summary =
      result.files.length === 1
        ? `Generated 1 image: ${result.files[0]?.path}`
        : `Generated ${result.files.length} images:\n${result.files
            .map((f, i) => `  ${i + 1}. ${f.path}`)
            .join("\n")}`;

    return {
      content: [
        {
          type: "text" as const,
          text: result.text ? `${summary}\n\n${result.text}` : summary,
        },
      ],
      structuredContent: {
        files: result.files,
        model: result.model,
        text: result.text,
        usage: result.usage,
      },
    };
  } catch (error) {
    return errorResult(
      `generate_image failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}
