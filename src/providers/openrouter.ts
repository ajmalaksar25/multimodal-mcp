import { requireOpenRouterKey } from "../lib/env.js";
import { mediaKind } from "../lib/media.js";
import type { Capability, ProviderModel } from "../models/model.js";
import {
  ChatApi,
  type ChatResponse,
  chatResult,
  imagePart,
} from "./chatApi.js";
import type {
  AnalyzeMediaOptions,
  GenerateImageResult,
  GenerateResult,
  GenerateTextOptions,
  ListedModel,
  Provider,
} from "./types.js";

const ANY_FREE_MODEL = "openrouter/free";

const isFree = (id: string): boolean =>
  id === ANY_FREE_MODEL || id.endsWith(":free");

// OpenRouter takes audio and video only from accounts with a paid balance, even
// for its free models, so those inputs are left to other providers.
const CAPABILITY_FOR: Record<string, Capability> = {
  text: "text",
  image: "image_understanding",
};

interface OpenRouterModel {
  id: string;
  name?: string;
  description?: string;
  context_length?: number;
  architecture?: { input_modalities?: string[] };
}

interface OpenRouterError {
  code?: number;
  message?: string;
}

type OpenRouterResponse = ChatResponse & {
  error?: OpenRouterError;
  choices?: Array<{ error?: OpenRouterError }>;
};

// Only OpenRouter's free models: a call can never cost money.
export class OpenRouterProvider implements Provider {
  readonly id = "openrouter";

  private readonly api = new ChatApi({
    name: "OpenRouter",
    baseUrl: () => "https://openrouter.ai/api/v1",
    key: requireOpenRouterKey,
    retries: 4, // free models are often busy, and a new try picks another
  });

  async discoverModels(): Promise<ListedModel[]> {
    const { data = [] } = await this.api.json<{ data?: OpenRouterModel[] }>(
      "/models",
      { method: "GET" },
    );
    const isAlias = (id: string): boolean => id.startsWith("~");
    return data
      .filter(({ id }) => id && isFree(id) && !isAlias(id))
      .map((m) => ({
        id: m.id,
        displayName: m.name,
        description: m.description,
        contextWindow: m.context_length,
        inputs: m.architecture?.input_modalities,
      }));
  }

  describeModel(listed: ListedModel): ProviderModel {
    const { id, displayName, description, contextWindow, inputs } = listed;
    return {
      id,
      provider: this.id,
      displayName: displayName ?? id,
      description,
      capabilities: (inputs ?? []).flatMap((i) => CAPABILITY_FOR[i] ?? []),
      contextWindow,
      costTier: "free",
      price: {
        per1MInput: 0,
        per1MCachedInput: 0,
        per1MOutput: 0,
        source: "api",
      },
    };
  }

  bundledModels(): ProviderModel[] {
    return [
      this.describeModel({
        id: ANY_FREE_MODEL,
        displayName: "Free Models Router",
        description: "Picks one of OpenRouter's free models at random.",
        inputs: ["text", "image"],
      }),
    ];
  }

  defaultModel(
    _capability: Capability,
    models: ProviderModel[],
  ): ProviderModel | undefined {
    return models.find((m) => m.id === ANY_FREE_MODEL);
  }

  knownModel(id: string): ProviderModel {
    return this.describeModel({ id });
  }

  refusalFor(id: string): string | undefined {
    if (isFree(id)) return undefined;
    return `OpenRouter is limited to its free models here, and ${id} isn't one. Their ids end in ":free"; list_models with provider "openrouter" shows them.`;
  }

  async validate(): Promise<void> {
    await this.api.json("/key", { method: "GET" });
  }

  generateText(opts: GenerateTextOptions): Promise<GenerateResult> {
    return this.chat(opts, [
      ...(opts.system ? [{ role: "system", content: opts.system }] : []),
      { role: "user", content: opts.prompt },
    ]);
  }

  async analyzeMedia(opts: AnalyzeMediaOptions): Promise<GenerateResult> {
    const media = [opts, ...(opts.more ?? [])];
    if (media.some((m) => mediaKind(m.mimeType) !== "image")) {
      throw new Error(
        'OpenRouter takes audio and video only from accounts with a paid balance, so it is used for text and images here. Use provider "gemini" or "vertex".',
      );
    }
    const images = await Promise.all(media.map(imagePart));
    return this.chat(opts, [
      {
        role: "user",
        content: [{ type: "text", text: opts.prompt }, ...images],
      },
    ]);
  }

  async generateImage(): Promise<GenerateImageResult> {
    throw new Error("OpenRouter has no free models that make images.");
  }

  private async chat(
    opts: Pick<
      GenerateTextOptions,
      "model" | "temperature" | "maxOutputTokens"
    >,
    messages: object[],
  ): Promise<GenerateResult> {
    const refusal = this.refusalFor(opts.model);
    if (refusal) throw new Error(refusal);
    const json = await this.api.postJson<OpenRouterResponse>(
      "/chat/completions",
      {
        model: opts.model,
        messages,
        temperature: opts.temperature,
        max_tokens: opts.maxOutputTokens,
        provider: { max_price: { prompt: 0, completion: 0 } },
      },
    );
    // OpenRouter reports a failure at the model's host inside a 200 response.
    const error = json.error ?? json.choices?.[0]?.error;
    if (error) {
      throw Object.assign(
        new Error(
          `OpenRouter: ${opts.model} failed (${error.code ?? "no code"}): ${error.message ?? "no reason given"}`,
        ),
        { status: error.code },
      );
    }
    return chatResult(json, json.model ?? opts.model);
  }
}
