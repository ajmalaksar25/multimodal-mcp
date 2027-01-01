import type { Capability, ProviderModel } from "../models/model.js";

export interface GenerateTextOptions {
  model: string;
  prompt: string;
  system?: string;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface MediaInput {
  filePath: string; // a local path or an http(s) URL
  mimeType: string;
  data?: Blob; // what the file holds; absent for a URL
}

// Which part of a video to watch, and how closely.
export interface VideoClip {
  startSec?: number;
  endSec?: number;
  fps?: number;
}

export interface AnalyzeMediaOptions extends MediaInput {
  clip?: VideoClip;
  model: string;
  more?: MediaInput[];
  prompt: string;
  inlineThresholdBytes?: number;
  processingTimeoutMs?: number;
  temperature?: number;
  maxOutputTokens?: number;
}

interface ImageBytes {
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
  // ignores the rest.
  size?: string; // pixel dimensions, e.g. "1024x1024"
  n?: number;
  quality?: string;
  background?: string;
  outputFormat?: string;
  mask?: ImageBytes;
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
  resolution?: string;
  negativePrompt?: string;
  generateAudio?: boolean;
  n?: number;
  inputImages?: ImageBytes[];
  processingTimeoutMs?: number;
  providerParams?: Record<string, unknown>;
}

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number; // includes thoughtsTokens and imageTokens
  thoughtsTokens?: number;
  cachedTokens?: number; // part of promptTokens
  imageInputTokens?: number; // part of promptTokens
  imageTokens?: number;
  videoTokens?: number;
}

export interface GenerateResult {
  text: string;
  model: string;
  noTextReason?: string;
  usage?: TokenUsage;
}

export interface GenerateImageResult {
  model: string;
  files: Array<{ path: string; mimeType: string; bytes: number }>;
  text?: string;
  usage?: TokenUsage;
}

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

export interface ListedModel {
  id: string;
  displayName?: string;
  description?: string;
  contextWindow?: number;
  inputs?: string[]; // what it accepts, when the provider says: text, image…
}

export interface Provider {
  readonly id: string;
  // The models this account can call, asked of the provider. Throws when the
  // provider can't be asked; the registry saves the list and handles failures.
  discoverModels(): Promise<ListedModel[]>;
  // Adds what the provider's list leaves out: capabilities, price, cost tier.
  describeModel(listed: ListedModel): ProviderModel;
  // What to offer while the provider can't be asked, so the surface never goes
  // dark.
  bundledModels(): ProviderModel[];
  // The model to use for a capability when the caller names none, out of the
  // ones on offer, or undefined to let the registry pick the first unpaid match.
  defaultModel(
    capability: Capability,
    models: ProviderModel[],
  ): ProviderModel | undefined;
  // What is known about an id the provider doesn't list, such as a retired
  // one the API still accepts, so its calls can be priced.
  knownModel?(id: string): ProviderModel | undefined;
  // Why this connector won't call a model it doesn't list, if it won't.
  refusalFor?(id: string): string | undefined;
  // Auth/connectivity check (lists one model). Throws if creds are rejected.
  validate(): Promise<void>;
  generateText(opts: GenerateTextOptions): Promise<GenerateResult>;
  analyzeMedia(opts: AnalyzeMediaOptions): Promise<GenerateResult>;
  generateImage(opts: GenerateImageOptions): Promise<GenerateImageResult>;
  generateVideo?(opts: GenerateVideoOptions): Promise<GenerateVideoResult>;
}
