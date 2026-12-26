import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { vertexLocation } from "../lib/env.js";
import { detectImageMimeType } from "../lib/image.js";
import { isUrl, resolvePath } from "../lib/paths.js";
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
  type TokenUsage,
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

// Output fields every model-calling tool shares.
export const usageOutput = {
  usage: z
    .object({
      promptTokens: z.number().optional(),
      completionTokens: z.number().optional(),
      thoughtsTokens: z.number().optional(),
      cachedTokens: z.number().optional(),
      imageTokens: z.number().optional(),
    })
    .optional(),
  cost_usd: z
    .number()
    .optional()
    .describe("Cost at paid-tier list prices. Absent when unknown."),
  cost_note: z.string().optional().describe("Why cost_usd is absent."),
};

// Logs a call and returns what it cost: `fields` for structuredContent, and
// `block`, a second content block so the answer in the first stays as it was.
export async function recordCall(call: {
  tool: string;
  model: string;
  backend?: Backend;
  usage?: TokenUsage;
  imageCount?: number;
  imageSize?: string;
}) {
  const { tool, model, usage, imageCount, imageSize } = call;
  const backend = call.backend ?? defaultBackend();
  const costUsd = estimateCost(
    model,
    { ...usage, imageCount, imageSize },
    backend === "vertex" ? vertexLocation() : undefined,
  );
  await logUsage({
    ts: new Date().toISOString(),
    tool,
    model,
    backend,
    promptTokens: usage?.promptTokens,
    completionTokens: usage?.completionTokens,
    imageCount,
    costUsd,
  });

  const note =
    usage?.promptTokens == null ||
    (usage.completionTokens == null && !imageCount)
      ? "cost unknown: the API returned no token counts"
      : `price unknown for ${model}`;
  const amount = costUsd?.toFixed(9).replace(/\.?0+$/, "");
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
// paths and URLs, detect mime types, pick a model, then hand off to the provider.
export async function runMediaAnalysis(
  inputs: string[],
  args: MediaAnalysisArgs,
  spec: MediaAnalysisSpec,
) {
  const backend = args.backend ?? defaultBackend();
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
      ...first,
      more: more.length > 0 ? more : undefined,
      prompt: args.prompt ?? spec.defaultPrompt,
      temperature: args.temperature,
      maxOutputTokens: args.max_output_tokens,
      backend: args.backend,
    });

    const cost = await recordCall({
      tool: spec.toolName,
      model: result.model,
      backend,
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
    const context = inputs.some(isUrl)
      ? ` (URL input, ${backend} backend)`
      : "";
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
  analyze: (opts: AnalyzeMediaOptions) => Promise<GenerateResult>;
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
          `${spec.pathDescribe} Or an http(s) URL, which Google fetches (public only). Pass an array to ask one question about several.`,
        ),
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
      analyze: spec.analyze,
      defaultPrompt: spec.defaultPrompt,
    });

  return { config, handle };
}
