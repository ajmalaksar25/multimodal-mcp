import { z } from "zod";
import { errorMessage } from "../lib/errors.js";
import {
  extensionFromMime,
  resolveOutputDir,
  timestampedFilename,
} from "../lib/output.js";
import { previewOf } from "../lib/preview.js";
import { callModel, mayBePaid } from "../models/registry.js";
import {
  AT_MOST,
  assertCapability,
  backendInput,
  errorResult,
  loadInlineImages,
  maxTextTokens,
  modelInput,
  providerInput,
  recordCall,
  reserveBudget,
  resolveSelection,
  runReserved,
  savedFiles,
  usageOutput,
} from "./shared.js";

export const generateImageConfig = {
  title: "Generate Image",
  description:
    "Create an image, or edit and combine existing ones, with Gemini (Nano Banana) or OpenAI (GPT Image). Saves the files and returns their paths.",
  inputSchema: {
    prompt: z
      .string()
      .min(1)
      .describe("The image to make, or the edit to apply to input_images."),
    input_images: z
      .array(z.string())
      .optional()
      .describe("Paths of images to edit, combine or use as reference."),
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
      .describe("Gemini. Best on Pro models."),
    image_size: z
      .enum(["1K", "2K", "4K"])
      .optional()
      .describe("Gemini Pro models."),
    size: z
      .string()
      .optional()
      .describe("OpenAI: e.g. 1024x1024, 1536x1024 or auto."),
    n: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("OpenAI: how many images."),
    quality: z
      .string()
      .optional()
      .describe("OpenAI: low, medium, high or auto."),
    background: z
      .string()
      .optional()
      .describe("OpenAI: transparent, opaque or auto."),
    output_format: z.string().optional().describe("OpenAI: png, jpeg or webp."),
    model: modelInput,
    output_dir: z
      .string()
      .optional()
      .describe("Absolute folder path. Default: ~/.multimodal-mcp/images."),
    confirm_paid: z
      .boolean()
      .optional()
      .describe("Must be true for a paid model or one with no known price."),
    preview: z
      .boolean()
      .optional()
      .describe(
        "Also return a small copy of the image, so you can see the result.",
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
  preview?: boolean;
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

    if (mayBePaid(model) && args.confirm_paid !== true) {
      return errorResult(
        model.costTier === "paid"
          ? `Model ${model.id} is in the 'paid' cost tier. Re-call with confirm_paid: true to proceed.`
          : `Model ${model.id} has no verified cost. Re-call with confirm_paid: true to proceed.`,
      );
    }

    const outputDir = await resolveOutputDir(args.output_dir, "images");
    const inputImages = args.input_images?.length
      ? await loadInlineImages(args.input_images)
      : undefined;

    const inputTokens = (inputImages?.length ?? 0) * AT_MOST.tokensPerImage;
    const imageCount = args.n ?? 1;
    const reservation = await reserveBudget(selected, {
      promptTokens: maxTextTokens(args.prompt) + inputTokens,
      imageInputTokens: inputTokens,
      imageCount,
      imageSize: args.image_size,
      imageTokens:
        model.price?.perImage == null
          ? imageCount * AT_MOST.tokensPerImage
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

    return {
      content: [
        {
          type: "text" as const,
          text: savedFiles("image", result.files, result.text),
        },
        cost.block,
        ...(args.preview ? await previews(result.files) : []),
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
    return errorResult(`generate_image failed: ${errorMessage(error)}`);
  }
}

async function previews(files: Array<{ path: string; mimeType: string }>) {
  const [first, ...more] = files;
  if (!first) return [];
  // The image is made and paid for, so a failed preview is only a remark.
  const preview = await previewOf(first.path, first.mimeType).catch(() => null);
  if (!preview) {
    return [
      {
        type: "text" as const,
        text: "No preview: the image is too large or unreadable. Open the file to see it.",
      },
    ];
  }
  const image = {
    type: "image" as const,
    data: preview.toString("base64"),
    mimeType: first.mimeType,
  };
  const note = {
    type: "text" as const,
    text: `The preview shows image 1 of ${files.length}.`,
  };
  return more.length > 0 ? [image, note] : [image];
}
