import { z } from "zod";
import { permittedFile } from "../lib/access.js";
import { type Reservation, reserve } from "../lib/budget.js";
import { vertexLocation } from "../lib/env.js";
import { errorMessage } from "../lib/errors.js";
import {
  detectMime,
  type MediaKind,
  mediaKind,
  openMedia,
  toBase64,
} from "../lib/media.js";
import { isUrl } from "../lib/paths.js";
import { logUsage } from "../lib/usage.js";
import {
  type Capability,
  callModel,
  estimateCost,
  type ProviderModel,
  qualifiedId,
  type Selection,
  selectModel,
  type UsageCounts,
} from "../models/registry.js";
import { MaybeBilledError } from "../providers/billing.js";
import type { MediaInput, TokenUsage, VideoClip } from "../providers/types.js";

export function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

export const TOOL_FOR: Partial<Record<Capability, string>> = {
  text: "generate_text",
  image_generation: "generate_image",
  video_generation: "generate_video",
  image_understanding: "analyze_image",
  audio_understanding: "analyze_audio",
  video_understanding: "analyze_video",
};

export function assertCapability(
  model: ProviderModel,
  capability: Capability,
  tool: string,
): ReturnType<typeof errorResult> | null {
  const capabilitiesUnknown = model.capabilities.length === 0;
  if (capabilitiesUnknown || model.capabilities.includes(capability)) {
    return null;
  }
  const tools = [
    ...new Set(model.capabilities.map((c) => TOOL_FOR[c]).filter(Boolean)),
  ];
  const hint = tools.length
    ? ` It supports: ${model.capabilities.join(", ")} — try ${tools.join(" / ")}.`
    : "";
  return errorResult(
    `Model ${qualifiedId(model)} can't be used with ${tool} (needs ${capability}).${hint}`,
  );
}

export const AT_MOST = {
  outputTokens: 65_536,
  tokensPerImage: 10_000,
  mediaTokens: 1_000_000,
  mediaTokensPerByte: 0.1,
  videoSeconds: 15,
  tokensPerVideoSecond: 6_000,
};

export const maxTextTokens = (...texts: Array<string | undefined>): number =>
  Buffer.byteLength(texts.join(""));

export async function reserveBudget(
  { provider, model }: Selection,
  planned: UsageCounts,
): Promise<Reservation | { error: ReturnType<typeof errorResult> }> {
  const estimate = costOfCall(provider.id, model, {
    ...planned,
    promptTokens: Math.min(
      planned.promptTokens ?? 0,
      model.contextWindow ?? Number.POSITIVE_INFINITY,
      model.price?.upToInputTokens ?? Number.POSITIVE_INFINITY,
    ),
  });
  const reserved = await reserve(estimate, qualifiedId(model));
  return "refused" in reserved
    ? { error: errorResult(reserved.refused) }
    : reserved;
}

export async function runReserved<T>(
  reservation: Reservation,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    await reservation.settle(error instanceof MaybeBilledError ? undefined : 0);
    throw error;
  }
}

function costOfCall(
  providerId: string,
  model: ProviderModel,
  usage: UsageCounts,
): number | undefined {
  return estimateCost(
    model,
    usage,
    providerId === "vertex" ? vertexLocation() : undefined,
  );
}

export function savedFiles(
  noun: string,
  files: Array<{ path: string }>,
  text?: string,
): string {
  const [first, ...more] = files;
  const list = files.map((f, i) => `  ${i + 1}. ${f.path}`).join("\n");
  const summary =
    more.length === 0
      ? `Generated 1 ${noun}: ${first?.path}`
      : `Generated ${files.length} ${noun}s:\n${list}`;
  return text ? `${summary}\n\n${text}` : summary;
}

export const providerInput = z
  .string()
  .optional()
  .describe(
    "gemini, vertex, openai or openrouter. Default: the user's setting.",
  );

export const backendInput = z
  .string()
  .optional()
  .describe("Old name of provider.");

export const modelInput = z
  .string()
  .optional()
  .describe("Model id from list_models. Default: a cheap suitable one.");

export async function resolveSelection(
  args: { model?: string; provider?: string; backend?: string },
  capability: Capability,
): Promise<Selection | { error: ReturnType<typeof errorResult> }> {
  const result = await selectModel({
    model: args.model,
    provider: args.provider ?? args.backend,
    capability,
  });
  if ("error" in result) return { error: errorResult(result.error) };
  return result;
}

const tokenCounts = {
  promptTokens: z.number().optional(),
  completionTokens: z.number().optional(),
  thoughtsTokens: z.number().optional(),
  cachedTokens: z.number().optional(),
  imageInputTokens: z.number().optional(),
  imageTokens: z.number().optional(),
  videoTokens: z.number().optional(),
};

export const usageOutput = {
  usage: z.object(tokenCounts).optional(),
  cost_usd: z
    .number()
    .optional()
    .describe("Cost at paid-tier list prices. Absent when unknown."),
  cost_note: z.string().optional().describe("Why cost_usd is absent."),
};

export const videoUsageOutput = {
  ...usageOutput,
  usage: z
    .object({
      ...tokenCounts,
      videoSeconds: z.number().optional(),
      videoCount: z.number().optional(),
    })
    .optional(),
};

export async function recordCall(call: {
  tool: string;
  providerId: string;
  model: ProviderModel;
  reservation: Reservation;
  usage?: TokenUsage & { videoSeconds?: number; videoCount?: number };
  imageCount?: number;
  imageSize?: string;
}) {
  const { tool, providerId, model, usage, imageCount, imageSize } = call;
  const costUsd = costOfCall(providerId, model, {
    ...usage,
    imageCount,
    imageSize,
  });
  await call.reservation.settle(costUsd);
  await logUsage({
    ts: new Date().toISOString(),
    tool,
    model: model.id,
    backend: providerId,
    promptTokens: usage?.promptTokens,
    completionTokens: usage?.completionTokens,
    imageCount,
    videoSeconds: usage?.videoSeconds,
    videoCount: usage?.videoCount,
    costUsd,
  });

  const amount = costUsd?.toFixed(9).replace(/\.?0+$/, "");
  const note = unknownCostNote(model, usage, imageCount);
  const tokens =
    usage?.promptTokens == null
      ? ""
      : ` (${usage.promptTokens} input + ${usage.completionTokens ?? "?"} output tokens)`;
  return {
    fields: costUsd === undefined ? { cost_note: note } : { cost_usd: costUsd },
    block: {
      type: "text" as const,
      text: `${amount === undefined ? note : `cost_usd: ${amount}`}${tokens}`,
    },
  };
}

function unknownCostNote(
  model: ProviderModel,
  usage: (TokenUsage & { videoSeconds?: number }) | undefined,
  imageCount: number | undefined,
): string {
  if (model.price?.perSecond != null && usage?.videoSeconds == null) {
    return "cost unknown: no clip length was given";
  }
  const billedByToken = model.price?.perSecond == null;
  const counted =
    usage?.promptTokens != null &&
    (usage.completionTokens != null || Boolean(imageCount));
  return billedByToken && !counted
    ? "cost unknown: the API returned no token counts"
    : `price unknown for ${model.id}${model.price?.upToInputTokens ? " with a prompt this long" : ""}`;
}

const VIDEO_PROCESSING_TIMEOUT_MS = 15 * 60_000;

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export async function loadInlineImages(
  paths: string[],
): Promise<Array<{ data: string; mimeType: string }>> {
  const images: Array<{ data: string; mimeType: string }> = [];
  for (const p of paths) {
    const filePath = await permittedFile(p, "Reference image");
    const mimeType = detectMime(filePath, "image");
    if (!mimeType) {
      throw new Error(
        `Unsupported reference image type: ${filePath}. Supported: jpg, png, webp, gif, heic, heif.`,
      );
    }
    const data = await toBase64(await openMedia(filePath, mimeType));
    images.push({ data, mimeType });
  }
  return images;
}

export interface MediaAnalysisArgs {
  prompt?: string;
  model?: string;
  mime_type?: string;
  temperature?: number;
  max_output_tokens?: number;
  provider?: string;
  backend?: string;
  start_sec?: number;
  end_sec?: number;
  fps?: number;
}

const videoInput = {
  start_sec: z
    .number()
    .min(0)
    .optional()
    .describe("Watch from this second. Use with end_sec to zoom in."),
  end_sec: z.number().positive().optional(),
  fps: z
    .number()
    .positive()
    .max(24)
    .optional()
    .describe(
      "Frames looked at per second. The default, 1, misses most things shorter than a second: use 5 for screen recordings, 10-24 on a few seconds for fast motion. Cost rises with it.",
    ),
};

function clipOf(args: MediaAnalysisArgs): VideoClip | undefined {
  const { start_sec: startSec, end_sec: endSec, fps } = args;
  if (startSec === undefined && endSec === undefined && fps === undefined) {
    return undefined;
  }
  if (endSec !== undefined && endSec <= (startSec ?? 0)) {
    throw new Error("end_sec must be after start_sec.");
  }
  return { startSec, endSec, fps };
}

async function runMediaAnalysis(
  inputs: string[],
  args: MediaAnalysisArgs,
  { kind, supportedHint, defaultPrompt }: AnalyzeToolSpec,
) {
  const tool = `analyze_${kind}`;
  const capability: Capability = `${kind}_understanding`;
  let servedBy = "";
  try {
    const clip = clipOf(args);
    if (args.mime_type && !mediaKind(args.mime_type)) {
      return errorResult(
        `Invalid mime_type: ${args.mime_type}. Use an image, audio or video type, e.g. for ${supportedHint}.`,
      );
    }
    const media: MediaInput[] = [];
    for (const input of inputs) {
      const url = isUrl(input);
      const filePath = url
        ? input
        : await permittedFile(input, `${cap(kind)} file`);
      const mimeType = args.mime_type ?? detectMime(filePath, kind);
      if (!mimeType) {
        return errorResult(
          `Could not detect ${kind} mime type from extension${inputs.length > 1 || url ? ` of ${filePath}` : ""}. Supported: ${supportedHint}. Pass mime_type explicitly to override.`,
        );
      }
      const data = url ? undefined : await openMedia(filePath, mimeType);
      media.push({ filePath, mimeType, data });
    }
    const [first, ...more] = media;
    if (!first) return errorResult(`No ${kind} given.`);

    const selected = await resolveSelection(args, capability);
    if ("error" in selected) return selected.error;
    const { provider, model } = selected;
    servedBy = provider.id;

    const prompt = args.prompt ?? defaultPrompt;
    const reservation = await reserveBudget(selected, {
      promptTokens: media.reduce(
        (sum, { mimeType, data }) =>
          sum +
          (mediaKind(mimeType) === "image"
            ? AT_MOST.tokensPerImage
            : Math.min(
                AT_MOST.mediaTokens,
                (data?.size ?? Infinity) *
                  AT_MOST.mediaTokensPerByte *
                  Math.max(1, clip?.fps ?? 1),
              )),
        maxTextTokens(prompt),
      ),
      completionTokens: args.max_output_tokens ?? AT_MOST.outputTokens,
    });
    if ("error" in reservation) return reservation.error;

    const result = await callModel(selected, capability, () =>
      runReserved(reservation, () =>
        provider.analyzeMedia({
          model: model.id,
          ...first,
          more: more.length > 0 ? more : undefined,
          clip,
          prompt,
          processingTimeoutMs:
            kind === "video" ? VIDEO_PROCESSING_TIMEOUT_MS : undefined,
          temperature: args.temperature,
          maxOutputTokens: args.max_output_tokens,
        }),
      ),
    );

    const cost = await recordCall({
      tool,
      providerId: provider.id,
      model,
      reservation,
      usage: result.usage,
    });

    if (result.noTextReason) {
      const failed = errorResult(
        `Model ${result.model} returned no text (${result.noTextReason}).`,
      );
      return { ...failed, content: [...failed.content, cost.block] };
    }

    return {
      content: [{ type: "text" as const, text: result.text }, cost.block],
      structuredContent: {
        text: result.text,
        model: result.model,
        provider: provider.id,
        mime_type: first.mimeType,
        file_path: first.filePath,
        ...(more.length > 0 && {
          files: media.map((m) => ({
            file_path: m.filePath,
            mime_type: m.mimeType,
          })),
        }),
        usage: result.usage,
        ...cost.fields,
      },
    };
  } catch (error) {
    const context =
      servedBy && inputs.some(isUrl) ? ` (URL input, ${servedBy} backend)` : "";
    return errorResult(`${tool} failed${context}: ${errorMessage(error)}`);
  }
}

export interface AnalyzeToolSpec {
  kind: MediaKind;
  supportedHint: string;
  mimeExample: string;
  description: string;
  defaultTask: string;
  defaultPrompt: string;
}

export function makeAnalyzeTool(spec: AnalyzeToolSpec) {
  const { kind } = spec;
  const title = `Analyze ${cap(kind)}`;
  const config = {
    title,
    description: spec.description,
    inputSchema: {
      [kind]: z
        .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
        .describe(
          `Absolute path (${spec.supportedHint}) or public http(s) URL. An array asks one question about several.`,
        ),
      prompt: z
        .string()
        .optional()
        .describe(`What to do or answer. Default: ${spec.defaultTask}.`),
      ...(kind === "video" && videoInput),
      model: modelInput,
      mime_type: z
        .string()
        .optional()
        .describe(
          `Only if the extension doesn't tell, e.g. ${spec.mimeExample}.`,
        ),
      temperature: z.number().min(0).max(2).optional(),
      max_output_tokens: z.number().int().positive().optional(),
      provider: providerInput,
      backend: backendInput,
    },
    outputSchema: {
      text: z.string(),
      model: z.string(),
      provider: z.string(),
      mime_type: z.string(),
      file_path: z.string(),
      files: z
        .array(z.object({ file_path: z.string(), mime_type: z.string() }))
        .optional()
        .describe("Every input, when more than one was given."),
      ...usageOutput,
    },
    annotations: {
      title,
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  };

  const handle = (args: MediaAnalysisArgs & Record<string, unknown>) =>
    runMediaAnalysis([args[kind] ?? ""].flat().map(String), args, spec);

  return { config, handle };
}
