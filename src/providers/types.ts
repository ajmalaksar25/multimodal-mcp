import type { Capability, ProviderModel } from "../models/model.js";

// Call options are provider-neutral: the provider instance knows its own
// credentials/transport, so no backend/key fields leak into the tool layer.

export interface GenerateTextOptions {
  model: string;
  prompt: string;
  system?: string;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface AnalyzeMediaOptions {
  model: string;
  filePath: string; // a local path or an http(s) URL
  mimeType: string;
  more?: Array<{ filePath: string; mimeType: string }>; // further files
  prompt: string;
  inlineThresholdBytes?: number;
  processingTimeoutMs?: number;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface ImageBytes {
  data: string; // base64
  mimeType: string;
}

export interface GenerateImageOptions {
  model: string;
  prompt: string;
  outputDir: string;
  filenameFn: (mimeType: string, index: number) => string;
  temperature?: number;
  inputImages?: ImageBytes[];
  // Neutral cross-provider levers — a connector maps the ones it supports and
  // ignores the rest; genuinely vendor-unique knobs go in providerParams.
  size?: string; // pixel dimensions, e.g. "1024x1024"
  n?: number; // number of images to produce
  quality?: string; // provider-scoped values, e.g. "low" | "medium" | "high" | "auto"
  background?: string; // e.g. "transparent" | "opaque" | "auto"
  outputFormat?: string; // e.g. "png" | "jpeg" | "webp"
  mask?: ImageBytes; // inpainting mask for edits
  // Gemini/Imagen vocabulary — provider-scoped; other connectors ignore.
  aspectRatio?: string;
  imageSize?: string;
  providerParams?: Record<string, unknown>;
}

export interface GenerateVideoOptions {
  model: string;
  prompt: string;
  outputDir: string;
  filenameFn: (mimeType: string, index: number) => string;
  durationSec?: number;
  aspectRatio?: string;
  resolution?: string; // e.g. "720p" | "1080p" | "1280x720"
  negativePrompt?: string;
  generateAudio?: boolean;
  n?: number; // number of clips
  inputImages?: ImageBytes[]; // first-frame / reference conditioning
  processingTimeoutMs?: number;
  providerParams?: Record<string, unknown>;
}

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number; // includes thoughtsTokens and imageTokens
  thoughtsTokens?: number;
  cachedTokens?: number; // part of promptTokens
  imageTokens?: number; // generated image output
}

export interface GenerateResult {
  text: string;
  model: string;
  noTextReason?: string; // why `text` is empty, e.g. MAX_TOKENS or SAFETY
  usage?: TokenUsage;
}

export interface GenerateImageResult {
  model: string;
  files: Array<{ path: string; mimeType: string; bytes: number }>;
  text?: string;
  usage?: TokenUsage;
}

// Video generation is async at every provider (submit → poll → download). The
// `status` discriminant is "complete" today (the method blocks until done);
// leaving it here makes a future `{ status: "pending"; jobId }` union member —
// plus an optional getVideoJob(jobId) — a purely ADDITIVE change, never a
// breaking one, if a model routinely exceeds the client tool-call timeout.
export interface GenerateVideoResult {
  model: string;
  status?: "complete";
  files: Array<{
    path: string;
    mimeType: string;
    bytes: number;
    durationSec?: number;
  }>;
  text?: string;
  usage?: TokenUsage & { videoSeconds?: number; videoCount?: number };
}

// A pluggable connector. Adding a provider = implementing this once; the
// registry discovers its models live and routes calls to it — no per-model
// hardcoding anywhere else.
export interface Provider {
  readonly id: string;
  // Live discovery; a connector falls back to a static seed on failure so the
  // surface never goes dark when an upstream list call fails.
  listModels(): Promise<ProviderModel[]>;
  // The curated default model id for a capability (used only when the caller
  // names no model), or undefined to let the registry pick the cheapest match.
  defaultModelId(capability: Capability): string | undefined;
  // What is known about an id that listModels doesn't return, such as a retired
  // one the API still accepts, so its calls can be priced.
  knownModel?(id: string): ProviderModel | undefined;
  // Auth/connectivity check (lists one model). Throws if creds are rejected.
  validate(): Promise<void>;
  generateText(opts: GenerateTextOptions): Promise<GenerateResult>;
  analyzeMedia(opts: AnalyzeMediaOptions): Promise<GenerateResult>;
  generateImage(opts: GenerateImageOptions): Promise<GenerateImageResult>;
  // Optional so text/image-only connectors need not implement it. The registry
  // routes here only when the selected model advertises `video_generation` and
  // the connector provides this method. (Execution lands in Phase 4.)
  generateVideo?(opts: GenerateVideoOptions): Promise<GenerateVideoResult>;
}
