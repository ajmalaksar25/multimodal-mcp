import { z } from "zod";
import {
  extensionFromMime,
  resolveOutputDir,
  timestampedFilename,
} from "../lib/output.js";
import { logUsage } from "../lib/usage.js";
import { defaultModelFor, estimateCost, findModel } from "../models/registry.js";
import {
  type Backend,
  defaultBackend,
  generateImage,
} from "../providers/gemini.js";
import {
  backendInput,
  budgetGuard,
  errorResult,
  loadInlineImages,
} from "./shared.js";

export const generateImageConfig = {
  title: "Generate Image",
  description:
    "Generate or edit images via Gemini multimodal output (Nano Banana family). Text-to-image by default; pass input_images for image-to-image editing, reference, or composition. Optionally set aspect_ratio and image_size (best on the Pro image models). Saves PNG/JPEG/WebP to disk and returns the paths. Default model is the cheap gemini-2.5-flash-image; paid models (nano-banana-pro-preview, gemini-3-pro-image-preview) require confirm_paid: true.",
  inputSchema: {
    prompt: z
      .string()
      .min(1)
      .describe(
        "Text prompt describing the image to generate, or the edit to apply when input_images are given. Be specific about subject, composition, style, lighting.",
      ),
    input_images: z
      .array(z.string())
      .optional()
      .describe(
        "Local image paths (jpg, png, webp, gif, heic, heif) used as references for image-to-image editing or composition. When set, the prompt edits/combines these.",
      ),
    aspect_ratio: z
      .enum([
        "1:1",
        "2:3",
        "3:2",
        "3:4",
        "4:3",
        "4:5",
        "5:4",
        "9:16",
        "16:9",
        "21:9",
      ])
      .optional()
      .describe("Output aspect ratio. Best supported on the Pro image models."),
    image_size: z
      .enum(["1K", "2K", "4K"])
      .optional()
      .describe(
        "Output resolution. Supported on the Pro image models (e.g. gemini-3-pro-image-preview).",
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
        "Directory to save generated images. Defaults to ~/.multimodal-mcp/images (override the root with MULTIMODAL_MCP_OUTPUT_DIR). Relative paths resolve against the server's working directory; prefer an absolute path.",
      ),
    confirm_paid: z
      .boolean()
      .optional()
      .describe(
        "Required (true) when invoking a model in the 'paid' cost tier. Refuses paid calls otherwise.",
      ),
    temperature: z.number().min(0).max(2).optional(),
    backend: backendInput,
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
  backend?: Backend;
  input_images?: string[];
  aspect_ratio?: string;
  image_size?: string;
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
        `Model ${modelId} uses provider "${entry.provider}", which is not supported yet (only gemini).`,
      );
    }
    // Unknown ids have unverifiable cost — gate them like paid models so an
    // off-registry paid model can't run up spend without explicit confirmation.
    if ((!entry || entry.costTier === "paid") && args.confirm_paid !== true) {
      return errorResult(
        entry
          ? `Model ${modelId} is in the 'paid' cost tier. Re-call with confirm_paid: true to proceed.`
          : `Model ${modelId} is not in the registry, so its cost can't be verified. Re-call with confirm_paid: true to proceed.`,
      );
    }

    const blocked = await budgetGuard();
    if (blocked) return blocked;

    const outputDir = await resolveOutputDir(args.output_dir, "images");
    const inputImages = args.input_images?.length
      ? await loadInlineImages(args.input_images)
      : undefined;

    const result = await generateImage({
      model: modelId,
      prompt: args.prompt,
      outputDir,
      filenameFn: (mimeType, index) =>
        timestampedFilename(extensionFromMime(mimeType), index),
      temperature: args.temperature,
      backend: args.backend,
      inputImages,
      aspectRatio: args.aspect_ratio,
      imageSize: args.image_size,
    });

    if (result.files.length === 0) {
      return errorResult(
        `Model ${modelId} returned no image data. Response text: ${result.text ?? "(none)"}`,
      );
    }

    await logUsage({
      ts: new Date().toISOString(),
      tool: "generate_image",
      model: result.model,
      backend: args.backend ?? defaultBackend(),
      promptTokens: result.usage?.promptTokens,
      completionTokens: result.usage?.completionTokens,
      imageCount: result.files.length,
      costUsd: estimateCost(result.model, {
        promptTokens: result.usage?.promptTokens,
        imageCount: result.files.length,
      }),
    });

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
