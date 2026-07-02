import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { detectImageMimeType } from "../lib/image.js";
import { checkDailyBudget, logUsage } from "../lib/usage.js";
import {
  type Capability,
  estimateCost,
  type ProviderModel,
  qualifiedId,
  type Selection,
  selectModel,
} from "../models/registry.js";
import type {
  AnalyzeMediaOptions,
  GenerateResult,
} from "../providers/types.js";

export function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

const TOOL_FOR: Partial<Record<Capability, string>> = {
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

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// Load local image files as base64 inline parts for image-to-image generation.
// Throws on a missing file or unsupported type (the caller's try/catch reports it).
export async function loadInlineImages(
  paths: string[],
): Promise<Array<{ data: string; mimeType: string }>> {
  const images: Array<{ data: string; mimeType: string }> = [];
  for (const p of paths) {
    const filePath = isAbsolute(p) ? p : resolve(p);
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
// path, detect the mime type, pick a provider+model, then hand off.
export async function runMediaAnalysis(
  rawPath: string,
  args: MediaAnalysisArgs,
  spec: MediaAnalysisSpec,
) {
  try {
    const filePath = isAbsolute(rawPath) ? rawPath : resolve(rawPath);
    if (!existsSync(filePath)) {
      return errorResult(`${cap(spec.mediaNoun)} file not found: ${filePath}`);
    }

    const mimeType = args.mime_type ?? spec.detectMime(filePath);
    if (!mimeType) {
      return errorResult(
        `Could not detect ${spec.mediaNoun} mime type from extension. Supported: ${spec.supportedHint}. Pass mime_type explicitly to override.`,
      );
    }

    const selected = await resolveSelection(args, spec.capability);
    if ("error" in selected) return selected.error;
    const { provider, model } = selected;

    const blocked = await budgetGuard();
    if (blocked) return blocked;

    const result = await provider.analyzeMedia({
      model: model.id,
      filePath,
      mimeType,
      prompt: args.prompt ?? spec.defaultPrompt,
      inlineThresholdBytes: spec.inlineThresholdBytes,
      processingTimeoutMs: spec.processingTimeoutMs,
      temperature: args.temperature,
      maxOutputTokens: args.max_output_tokens,
    });

    await logResult(spec.toolName, provider.id, model, result);

    return {
      content: [{ type: "text" as const, text: result.text }],
      structuredContent: {
        text: result.text,
        model: result.model,
        provider: provider.id,
        mime_type: mimeType,
        file_path: filePath,
        usage: result.usage,
      },
    };
  } catch (error) {
    return errorResult(
      `${spec.toolName} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// One usage record per model-hitting call. The `backend` field holds the
// serving provider id.
export async function logResult(
  tool: string,
  providerId: string,
  model: ProviderModel,
  result: GenerateResult,
): Promise<void> {
  await logUsage({
    ts: new Date().toISOString(),
    tool,
    model: result.model,
    backend: providerId,
    promptTokens: result.usage?.promptTokens,
    completionTokens: result.usage?.completionTokens,
    costUsd: estimateCost(model, {
      promptTokens: result.usage?.promptTokens,
      completionTokens: result.usage?.completionTokens,
    }),
  });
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
      [spec.mediaKey]: z.string().min(1).describe(spec.pathDescribe),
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
      usage: z
        .object({
          promptTokens: z.number().optional(),
          completionTokens: z.number().optional(),
        })
        .optional(),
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
    runMediaAnalysis(String(args[spec.mediaKey] ?? ""), args, {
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

export type { AnalyzeMediaOptions };
