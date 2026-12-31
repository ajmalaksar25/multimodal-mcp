import { z } from "zod";
import {
  extensionFromMime,
  resolveOutputDir,
  timestampedFilename,
} from "../lib/output.js";
import { callModel, effectiveCostTier } from "../models/registry.js";
import {
  assertCapability,
  backendInput,
  errorResult,
  loadInlineImages,
  PLANNED,
  providerInput,
  recordCall,
  reserveBudget,
  resolveSelection,
  runReserved,
  textTokens,
  usageOutput,
} from "./shared.js";

export const generateImageConfig = {
  title: "Generate Image",
  description:
    "Generate or edit images via a provider's multimodal image model (e.g. Gemini's Nano Banana family). Text-to-image by default; pass input_images for image-to-image editing, reference, or composition. Optionally set aspect_ratio and image_size (best on the Pro image models). Saves PNG/JPEG/WebP to disk and returns the paths. Defaults to the cheap gemini-3.1-flash-lite-image (1K images); paid or unverified-cost models require confirm_paid: true.",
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
        "Output resolution. Supported on the Pro image models (e.g. gemini-3-pro-image).",
      ),
    size: z
      .string()
      .optional()
      .describe(
        "Pixel dimensions, e.g. '1024x1024', '1536x1024', or 'auto'. Provider-dependent (OpenAI gpt-image).",
      ),
    n: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Number of images to generate (provider-dependent, e.g. OpenAI).",
      ),
    quality: z
      .string()
      .optional()
      .describe(
        "Quality, e.g. 'low' | 'medium' | 'high' | 'auto' (OpenAI gpt-image).",
      ),
    background: z
      .string()
      .optional()
      .describe(
        "Background, e.g. 'transparent' | 'opaque' | 'auto' (OpenAI gpt-image).",
      ),
    output_format: z
      .string()
      .optional()
      .describe(
        "Output image format, e.g. 'png' | 'jpeg' | 'webp' (OpenAI gpt-image).",
      ),
    model: z
      .string()
      .optional()
      .describe(
        "Model id (optionally 'provider:nativeId'). Defaults to a cheap image model. For others, call list_models with capability 'image_generation'.",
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
        "Required (true) when invoking a model in the 'paid' cost tier or one whose cost can't be verified. Refuses such calls otherwise.",
      ),
    temperature: z.number().min(0).max(2).optional(),
    provider: providerInput,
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
    provider: z.string(),
    text: z.string().optional(),
    ...usageOutput,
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
  provider?: string;
  backend?: string;
  input_images?: string[];
  aspect_ratio?: string;
  image_size?: string;
  size?: string;
  n?: number;
  quality?: string;
  background?: string;
  output_format?: string;
}

export async function handleGenerateImage(args: GenerateImageArgs) {
  try {
    const selected = await resolveSelection(args, "image_generation");
    if ("error" in selected) return selected.error;
    const { provider, model } = selected;

    const capError = assertCapability(
      model,
      "image_generation",
      "generate_image",
    );
    if (capError) return capError;

    // Gate paid models and any model whose cost we can't verify, so an expensive
    // or off-catalog model can't run up spend silently. A model with an
    // authoritative/overlay price counts as verifiable (effectiveCostTier), so
    // API-priced models from other providers aren't needlessly gated.
    const tier = effectiveCostTier(model);
    if ((tier == null || tier === "paid") && args.confirm_paid !== true) {
      return errorResult(
        tier === "paid"
          ? `Model ${model.id} is in the 'paid' cost tier. Re-call with confirm_paid: true to proceed.`
          : `Model ${model.id} has no verified cost. Re-call with confirm_paid: true to proceed.`,
      );
    }

    const outputDir = await resolveOutputDir(args.output_dir, "images");
    const inputImages = args.input_images?.length
      ? await loadInlineImages(args.input_images)
      : undefined;

    const inputTokens = (inputImages?.length ?? 0) * PLANNED.imageTokens;
    const imageCount = args.n ?? 1;
    const reservation = await reserveBudget(selected, {
      promptTokens: textTokens(args.prompt) + inputTokens,
      imageInputTokens: inputTokens,
      imageCount,
      imageSize: args.image_size,
      // Only for a model that has no price per image.
      imageTokens:
        model.price?.perImage == null
          ? imageCount * PLANNED.imageTokens
          : undefined,
    });
    if ("error" in reservation) return reservation.error;

    const result = await callModel(selected, "image_generation", () =>
      runReserved(reservation, () =>
        provider.generateImage({
          model: model.id,
          prompt: args.prompt,
          outputDir,
          filenameFn: (mimeType, index) =>
            timestampedFilename(extensionFromMime(mimeType), index),
          temperature: args.temperature,
          inputImages,
          aspectRatio: args.aspect_ratio,
          imageSize: args.image_size,
          size: args.size,
          n: args.n,
          quality: args.quality,
          background: args.background,
          outputFormat: args.output_format,
        }),
      ),
    );

    const cost = await recordCall({
      tool: "generate_image",
      providerId: provider.id,
      model,
      reservation,
      usage: result.usage,
      imageCount: result.files.length,
      imageSize: args.image_size,
    });

    if (result.files.length === 0) {
      const failed = errorResult(
        `Model ${model.id} returned no image data. Response text: ${result.text ?? "(none)"}`,
      );
      return { ...failed, content: [...failed.content, cost.block] };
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
        cost.block,
      ],
      structuredContent: {
        files: result.files,
        model: result.model,
        provider: provider.id,
        text: result.text,
        usage: result.usage,
        ...cost.fields,
      },
    };
  } catch (error) {
    return errorResult(
      `generate_image failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
