import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { detectImageMimeType } from "../lib/image.js";
import { resolvePath } from "../lib/paths.js";
import { checkDailyBudget, logUsage } from "../lib/usage.js";
import {
  type Capability,
  defaultModelFor,
  estimateCost,
  findModel,
} from "../models/registry.js";
import {
  type AnalyzeMediaOptions,
  type Backend,
  defaultBackend,
  type GenerateResult,
} from "../providers/gemini.js";

export function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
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

// Returns an error string if the model's provider isn't supported yet, else
// undefined. Only the gemini provider is wired up so far.
export function assertGeminiProvider(modelId: string): string | undefined {
  const entry = findModel(modelId);
  if (entry && entry.provider !== "gemini") {
    return `Model ${modelId} uses provider "${entry.provider}", which is not supported yet (only gemini).`;
  }
  return undefined;
}

// Shared tool input for selecting the Google serving backend.
export const backendInput = z
  .enum(["gemini", "vertex"])
  .optional()
  .describe(
    "Google backend: 'gemini' (AI Studio, GEMINI_API_KEY) or 'vertex' (Vertex AI, GCP_PROJECT_ID + ADC). Defaults to MULTIMODAL_GOOGLE_BACKEND or 'gemini'.",
  );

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
  backend?: Backend;
}

export interface MediaAnalysisSpec {
  toolName: string;
  mediaNoun: string;
  capability: Capability;
  supportedHint: string;
  detectMime: (filePath: string) => string | null;
  analyze: (opts: AnalyzeMediaOptions) => Promise<GenerateResult>;
  defaultPrompt: string;
}

// Shared body for analyze_audio / analyze_image / analyze_video: resolve the
// path, detect the mime type, pick a model, then hand off to the provider.
export async function runMediaAnalysis(
  rawPath: string,
  args: MediaAnalysisArgs,
  spec: MediaAnalysisSpec,
) {
  try {
    const filePath = resolvePath(rawPath);
    if (!existsSync(filePath)) {
      return errorResult(`${cap(spec.mediaNoun)} file not found: ${filePath}`);
    }

    const mimeType = args.mime_type ?? spec.detectMime(filePath);
    if (!mimeType) {
      return errorResult(
        `Could not detect ${spec.mediaNoun} mime type from extension. Supported: ${spec.supportedHint}. Pass mime_type explicitly to override.`,
      );
    }

    const modelId = args.model ?? defaultModelFor(spec.capability)?.id;
    if (!modelId) {
      return errorResult(
        `No ${spec.mediaNoun}-capable model available in registry.`,
      );
    }
    const providerError = assertGeminiProvider(modelId);
    if (providerError) return errorResult(providerError);

    const blocked = await budgetGuard();
    if (blocked) return blocked;

    const result = await spec.analyze({
      model: modelId,
      filePath,
      mimeType,
      prompt: args.prompt ?? spec.defaultPrompt,
      temperature: args.temperature,
      maxOutputTokens: args.max_output_tokens,
      backend: args.backend,
    });

    await logUsage({
      ts: new Date().toISOString(),
      tool: spec.toolName,
      model: result.model,
      backend: args.backend ?? defaultBackend(),
      promptTokens: result.usage?.promptTokens,
      completionTokens: result.usage?.completionTokens,
      costUsd: estimateCost(result.model, {
        promptTokens: result.usage?.promptTokens,
        completionTokens: result.usage?.completionTokens,
      }),
    });

    if (result.noTextReason) {
      return errorResult(
        `Model ${result.model} returned no text (${result.noTextReason}).`,
      );
    }

    return {
      content: [{ type: "text" as const, text: result.text }],
      structuredContent: {
        text: result.text,
        model: result.model,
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
  analyze: (opts: AnalyzeMediaOptions) => Promise<GenerateResult>;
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
          `Model id. Defaults to a cheap ${spec.mediaNoun}-capable model.`,
        ),
      mime_type: z
        .string()
        .optional()
        .describe(
          `Override extension-based mime type detection (e.g. '${spec.mimeExample}').`,
        ),
      temperature: z.number().min(0).max(2).optional(),
      max_output_tokens: z.number().int().positive().optional(),
      backend: backendInput,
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
      analyze: spec.analyze,
      defaultPrompt: spec.defaultPrompt,
    });

  return { config, handle };
}
