import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { vertexLocation } from "../lib/env.js";
import { detectImageMimeType } from "../lib/image.js";
import { isUrl, resolvePath } from "../lib/paths.js";
import { checkDailyBudget, logUsage } from "../lib/usage.js";
import {
  type Capability,
  callModel,
  estimateCost,
  type ProviderModel,
  qualifiedId,
  type Selection,
  selectModel,
} from "../models/registry.js";
import type { TokenUsage } from "../providers/types.js";

export function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

// The capabilities a tool uses, and which tool that is.
export const TOOL_FOR: Partial<Record<Capability, string>> = {
  text: "generate_text",
  image_generation: "generate_image",
  video_generation: "generate_video",
  image_understanding: "analyze_image",
  audio_understanding: "analyze_audio",
  video_understanding: "analyze_video",
};

// Guard against routing a model into the wrong modality (e.g. a video model
// into generate_image). Only asserts when the model's capabilities are known;
// an unknown passed-through id (empty capabilities) is left for the provider to
// validate. Returns an errorResult to return early, or null to proceed.
export function assertCapability(
  model: ProviderModel,
  capability: Capability,
  tool: string,
): ReturnType<typeof errorResult> | null {
  if (model.capabilities.length === 0) return null;
  if (model.capabilities.includes(capability)) return null;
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

// Refuse a model-invoking call once today's estimated spend hits DAILY_BUDGET_USD.
// Returns an errorResult to return early, or null to proceed.
export async function budgetGuard() {
  const status = await checkDailyBudget();
  if (status?.exceeded) {
    return errorResult(
      `Daily budget reached: ~$${status.spentToday.toFixed(4)} spent today (UTC) ≥ $${status.budget} (DAILY_BUDGET_USD). Raise it or wait until tomorrow.`,
    );
  }
  return null;
}

// Tool input for choosing a provider. Free-form (providers are pluggable); an
// unknown value yields a clear error at resolution time. `backend` is the
// deprecated pre-0.2.0 name, kept as an alias.
export const providerInput = z
  .string()
  .optional()
  .describe(
    "Provider to route to: 'gemini' (AI Studio), 'vertex' (Vertex AI), or another connected provider. Defaults to MULTIMODAL_GOOGLE_BACKEND or 'gemini'. Use a provider-qualified model id ('provider:nativeId') to route deterministically.",
  );

export const backendInput = z
  .string()
  .optional()
  .describe("Deprecated alias for `provider`.");

// Resolve provider+model for a tool call (honoring `provider`/`backend` alias),
// or return an errorResult the caller should return as-is.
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

// Output fields every model-calling tool shares.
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

// Logs a call and returns what it cost: `fields` for structuredContent, and
// `block`, a second content block so the answer in the first stays as it was.
export async function recordCall(call: {
  tool: string;
  providerId: string;
  model: ProviderModel;
  usage?: TokenUsage & { videoSeconds?: number; videoCount?: number };
  imageCount?: number;
  imageSize?: string;
}) {
  const { tool, providerId, model, usage, imageCount, imageSize } = call;
  const costUsd = estimateCost(
    model,
    { ...usage, imageCount, imageSize },
    providerId === "vertex" ? vertexLocation() : undefined,
  );
  await logUsage({
    ts: new Date().toISOString(),
    tool,
    model: model.id,
    backend: providerId, // the log's name for the serving provider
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

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// Load local image files as base64 inline parts for image-to-image generation.
// Throws on a missing file or unsupported type (the caller's try/catch reports it).
export async function loadInlineImages(
  paths: string[],
): Promise<Array<{ data: string; mimeType: string }>> {
  const images: Array<{ data: string; mimeType: string }> = [];
  for (const p of paths) {
    const filePath = resolvePath(p);
    if (!existsSync(filePath)) {
      throw new Error(`Reference image not found: ${filePath}`);
    }
    const mimeType = detectImageMimeType(filePath);
    if (!mimeType) {
      throw new Error(
        `Unsupported reference image type: ${filePath}. Supported: jpg, png, webp, gif, heic, heif.`,
      );
    }
    const bytes = await readFile(filePath);
    images.push({ data: bytes.toString("base64"), mimeType });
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
}

export interface MediaAnalysisSpec {
  toolName: string;
  mediaNoun: string;
  capability: Capability;
  supportedHint: string;
  detectMime: (filePath: string) => string | null;
  inlineThresholdBytes: number;
  processingTimeoutMs?: number;
  defaultPrompt: string;
}

// Shared body for analyze_audio / analyze_image / analyze_video: resolve the
// paths and URLs, detect mime types, pick a provider+model, then hand off.
export async function runMediaAnalysis(
  inputs: string[],
  args: MediaAnalysisArgs,
  spec: MediaAnalysisSpec,
) {
  let servedBy = "";
  try {
    const media: Array<{ filePath: string; mimeType: string }> = [];
    for (const input of inputs) {
      const url = isUrl(input);
      const filePath = url ? input : resolvePath(input);
      if (!url && !existsSync(filePath)) {
        return errorResult(
          `${cap(spec.mediaNoun)} file not found: ${filePath}`,
        );
      }
      const mimeType = args.mime_type ?? spec.detectMime(filePath);
      if (!mimeType) {
        return errorResult(
          `Could not detect ${spec.mediaNoun} mime type from extension${inputs.length > 1 || url ? ` of ${filePath}` : ""}. Supported: ${spec.supportedHint}. Pass mime_type explicitly to override.`,
        );
      }
      media.push({ filePath, mimeType });
    }
    const [first, ...more] = media;
    if (!first) return errorResult(`No ${spec.mediaNoun} given.`);

    const selected = await resolveSelection(args, spec.capability);
    if ("error" in selected) return selected.error;
    const { provider, model } = selected;
    servedBy = provider.id;

    const blocked = await budgetGuard();
    if (blocked) return blocked;

    const result = await callModel(selected, spec.capability, () =>
      provider.analyzeMedia({
        model: model.id,
        ...first,
        more: more.length > 0 ? more : undefined,
        prompt: args.prompt ?? spec.defaultPrompt,
        inlineThresholdBytes: spec.inlineThresholdBytes,
        processingTimeoutMs: spec.processingTimeoutMs,
        temperature: args.temperature,
        maxOutputTokens: args.max_output_tokens,
      }),
    );

    const cost = await recordCall({
      tool: spec.toolName,
      providerId: provider.id,
      model,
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
    return errorResult(
      `${spec.toolName} failed${context}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export interface AnalyzeToolSpec {
  toolName: string;
  title: string;
  mediaKey: string; // input arg name: "image" | "audio" | "video"
  mediaNoun: string;
  capability: Capability;
  supportedHint: string;
  mimeExample: string;
  description: string;
  pathDescribe: string;
  promptDescribe: string;
  defaultPrompt: string;
  detectMime: (filePath: string) => string | null;
  inlineThresholdBytes: number;
  processingTimeoutMs?: number;
}

// Builds the MCP tool config + handler for analyze_image/audio/video, which
// differ only by media type. The three tool files are thin specs over this.
export function makeAnalyzeTool(spec: AnalyzeToolSpec) {
  const config = {
    title: spec.title,
    description: spec.description,
    inputSchema: {
      [spec.mediaKey]: z
        .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
        .describe(
          `${spec.pathDescribe} Or an http(s) URL, which the provider fetches (public only). Pass an array to ask one question about several.`,
        ),
      prompt: z.string().optional().describe(spec.promptDescribe),
      model: z
        .string()
        .optional()
        .describe(
          `Model id (optionally 'provider:nativeId'). Defaults to a cheap ${spec.mediaNoun}-capable model.`,
        ),
      mime_type: z
        .string()
        .optional()
        .describe(
          `Override extension-based mime type detection (e.g. '${spec.mimeExample}').`,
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
      title: spec.title,
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  };

  const handle = (args: MediaAnalysisArgs & Record<string, unknown>) =>
    runMediaAnalysis([args[spec.mediaKey] ?? ""].flat().map(String), args, {
      toolName: spec.toolName,
      mediaNoun: spec.mediaNoun,
      capability: spec.capability,
      supportedHint: spec.supportedHint,
      detectMime: spec.detectMime,
      inlineThresholdBytes: spec.inlineThresholdBytes,
      processingTimeoutMs: spec.processingTimeoutMs,
      defaultPrompt: spec.defaultPrompt,
    });

  return { config, handle };
}
