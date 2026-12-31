import { z } from "zod";
import { errorMessage } from "../lib/errors.js";
import {
  extensionFromMime,
  resolveOutputDir,
  timestampedFilename,
} from "../lib/output.js";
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
  videoUsageOutput,
} from "./shared.js";

export const generateVideoConfig = {
  title: "Generate Video",
  description:
    "Create a short video from a prompt, with Gemini Omni or Veo. Always paid. The call lasts until the video is ready, 30 seconds to several minutes, then returns the saved path.",
  inputSchema: {
    prompt: z
      .string()
      .min(1)
      .describe("Subject, action, camera movement, style, lighting and sound."),
    input_images: z
      .array(z.string())
      .optional()
      .describe("Paths of images. The first is the starting frame."),
    duration_sec: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Clip length. The allowed range depends on the model."),
    aspect_ratio: z.enum(["16:9", "9:16"]).optional(),
    resolution: z.string().optional().describe("E.g. 720p or 1080p."),
    negative_prompt: z.string().optional().describe("What to avoid. Veo only."),
    generate_audio: z
      .boolean()
      .optional()
      .describe("Veo: with sound or not. Omni always adds sound."),
    n: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Number of clips. Veo only."),
    model: modelInput,
    output_dir: z
      .string()
      .optional()
      .describe("Absolute folder path. Default: ~/.multimodal-mcp/videos."),
    confirm_paid: z
      .boolean()
      .optional()
      .describe("Must be true: the user pays for the video."),
    provider: providerInput,
    backend: backendInput,
  },
  outputSchema: {
    files: z.array(
      z.object({
        path: z.string(),
        mimeType: z.string(),
        bytes: z.number(),
        durationSec: z.number().optional(),
      }),
    ),
    model: z.string(),
    provider: z.string(),
    text: z.string().optional(),
    ...videoUsageOutput,
  },
  annotations: {
    title: "Generate Video",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
};

export interface GenerateVideoArgs {
  prompt: string;
  model?: string;
  output_dir?: string;
  confirm_paid?: boolean;
  provider?: string;
  backend?: string;
  input_images?: string[];
  duration_sec?: number;
  aspect_ratio?: string;
  resolution?: string;
  negative_prompt?: string;
  generate_audio?: boolean;
  n?: number;
}

export async function handleGenerateVideo(args: GenerateVideoArgs) {
  try {
    const selected = await resolveSelection(args, "video_generation");
    if ("error" in selected) return selected.error;
    const { provider, model } = selected;

    const capError = assertCapability(
      model,
      "video_generation",
      "generate_video",
    );
    if (capError) return capError;

    const generate = provider.generateVideo?.bind(provider);
    if (!generate) {
      return errorResult(
        `Provider "${provider.id}" does not support video generation yet.`,
      );
    }

    if (mayBePaid(model) && args.confirm_paid !== true) {
      return errorResult(
        `Video generation with ${model.id} is paid${
          model.costTier === "paid" ? " (paid tier)" : " (cost unverified)"
        }. Re-call with confirm_paid: true to proceed.`,
      );
    }

    const outputDir = await resolveOutputDir(args.output_dir, "videos");
    const inputImages = args.input_images?.length
      ? await loadInlineImages(args.input_images)
      : undefined;

    const videoCount = args.n ?? 1;
    const videoSeconds =
      videoCount * (args.duration_sec ?? AT_MOST.videoSeconds);
    const reservation = await reserveBudget(selected, {
      promptTokens:
        maxTextTokens(args.prompt) +
        (inputImages?.length ?? 0) * AT_MOST.tokensPerImage,
      videoCount,
      videoSeconds,
      videoTokens: videoSeconds * AT_MOST.tokensPerVideoSecond,
    });
    if ("error" in reservation) return reservation.error;

    const result = await callModel(selected, "video_generation", () =>
      runReserved(reservation, () =>
        generate({
          model: model.id,
          prompt: args.prompt,
          outputDir,
          filenameFn: (mimeType, index) =>
            timestampedFilename(extensionFromMime(mimeType), index),
          durationSec: args.duration_sec,
          aspectRatio: args.aspect_ratio,
          resolution: args.resolution,
          negativePrompt: args.negative_prompt,
          generateAudio: args.generate_audio,
          n: args.n,
          inputImages,
        }),
      ),
    );

    const cost = await recordCall({
      tool: "generate_video",
      providerId: provider.id,
      model,
      reservation,
      usage: result.usage,
    });

    if (result.files.length === 0) {
      const failed = errorResult(
        `Model ${model.id} returned no video. It may have been filtered by safety policies. ${result.text ?? ""}`.trim(),
      );
      return { ...failed, content: [...failed.content, cost.block] };
    }

    return {
      content: [
        {
          type: "text" as const,
          text: savedFiles("video", result.files, result.text),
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
    return errorResult(`generate_video failed: ${errorMessage(error)}`);
  }
}
