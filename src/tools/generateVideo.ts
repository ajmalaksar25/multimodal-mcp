import { z } from "zod";
import {
  extensionFromMime,
  resolveOutputDir,
  timestampedFilename,
} from "../lib/output.js";
import { logUsage } from "../lib/usage.js";
import { effectiveCostTier, estimateCost } from "../models/registry.js";
import {
  assertCapability,
  backendInput,
  budgetGuard,
  errorResult,
  loadInlineImages,
  providerInput,
  resolveSelection,
} from "./shared.js";

export const generateVideoConfig = {
  title: "Generate Video",
  description:
    "Generate a video from a text prompt (and optionally a first-frame image) via a provider's video model (e.g. Google Veo). This is a long-running call — it submits the job, polls to completion (30s–several minutes), downloads the result, and returns the saved file path(s). Video models are paid; pass confirm_paid: true. Defaults to veo-3.1-fast-generate-preview.",
  inputSchema: {
    prompt: z
      .string()
      .min(1)
      .describe(
        "Text prompt describing the video: subject, action, camera movement, style, lighting.",
      ),
    input_images: z
      .array(z.string())
      .optional()
      .describe(
        "Local image path(s) to condition on (image-to-video / first frame). First image is used as the starting frame.",
      ),
    duration_sec: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Clip duration in seconds (provider-dependent range)."),
    aspect_ratio: z
      .enum(["16:9", "9:16"])
      .optional()
      .describe("Aspect ratio: 16:9 (landscape) or 9:16 (portrait)."),
    resolution: z
      .string()
      .optional()
      .describe(
        "Output resolution, e.g. '720p' or '1080p' (provider-dependent).",
      ),
    negative_prompt: z
      .string()
      .optional()
      .describe("What to avoid in the generated video."),
    generate_audio: z
      .boolean()
      .optional()
      .describe("Generate audio along with the video (Veo)."),
    n: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Number of clips to generate (provider-dependent)."),
    model: z
      .string()
      .optional()
      .describe(
        "Model id (optionally 'provider:nativeId'). Defaults to veo-3.1-fast-generate-preview.",
      ),
    output_dir: z
      .string()
      .optional()
      .describe(
        "Directory to save the video(s). Defaults to ~/.multimodal-mcp/videos (override the root with MULTIMODAL_MCP_OUTPUT_DIR). Prefer an absolute path.",
      ),
    confirm_paid: z
      .boolean()
      .optional()
      .describe(
        "Required (true) — video generation is paid. Refuses the call otherwise.",
      ),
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
    usage: z
      .object({
        promptTokens: z.number().optional(),
        completionTokens: z.number().optional(),
        videoSeconds: z.number().optional(),
        videoCount: z.number().optional(),
      })
      .optional(),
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

    if (!provider.generateVideo) {
      return errorResult(
        `Provider "${provider.id}" does not support video generation yet.`,
      );
    }

    // Video generation is always paid; gate unless the model is proven non-paid.
    const tier = effectiveCostTier(model);
    if ((tier == null || tier === "paid") && args.confirm_paid !== true) {
      return errorResult(
        `Video generation with ${model.id} is paid${
          tier === "paid" ? " (paid tier)" : " (cost unverified)"
        }. Re-call with confirm_paid: true to proceed.`,
      );
    }

    const blocked = await budgetGuard();
    if (blocked) return blocked;

    const outputDir = await resolveOutputDir(args.output_dir, "videos");
    const inputImages = args.input_images?.length
      ? await loadInlineImages(args.input_images)
      : undefined;

    const result = await provider.generateVideo({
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
    });

    if (result.files.length === 0) {
      return errorResult(
        `Model ${model.id} returned no video. It may have been filtered by safety policies. ${result.text ?? ""}`.trim(),
      );
    }

    await logUsage({
      ts: new Date().toISOString(),
      tool: "generate_video",
      model: result.model,
      backend: provider.id,
      promptTokens: result.usage?.promptTokens,
      completionTokens: result.usage?.completionTokens,
      videoSeconds: result.usage?.videoSeconds,
      videoCount: result.usage?.videoCount,
      costUsd: estimateCost(model, {
        promptTokens: result.usage?.promptTokens,
        videoSeconds: result.usage?.videoSeconds,
        videoCount: result.usage?.videoCount,
      }),
    });

    const summary =
      result.files.length === 1
        ? `Generated 1 video: ${result.files[0]?.path}`
        : `Generated ${result.files.length} videos:\n${result.files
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
        provider: provider.id,
        text: result.text,
        usage: result.usage,
      },
    };
  } catch (error) {
    return errorResult(
      `generate_video failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
