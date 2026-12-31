import { maybeBilled, wasCutOff } from "./billing.js";
import type { GenerateResult } from "./types.js";

export interface ChatResponse {
  model?: string;
  choices?: Array<{
    message?: { content?: string | null; refusal?: string | null };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

// The HTTP side of a service that speaks OpenAI's API.
export class ChatApi {
  constructor(
    private readonly service: {
      name: string;
      baseUrl: () => string;
      key: () => string;
      retries: number;
    },
  ) {}

  private async fetchWithRetry(
    path: string,
    init: RequestInit,
  ): Promise<Response> {
    const { baseUrl, key, retries } = this.service;
    const url = `${baseUrl()}${path}`;
    const headers = {
      Authorization: `Bearer ${key()}`,
      ...(init.headers as Record<string, string> | undefined),
    };
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, { ...init, headers });
      if (res.ok || !RETRYABLE.has(res.status) || attempt >= retries)
        return res;
      await res.body?.cancel().catch(() => {});
      const delayMs = 400 * 2 ** attempt + Math.floor(Math.random() * 250);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  async json<T>(path: string, init: RequestInit): Promise<T> {
    const res = await this.fetchWithRetry(path, init);
    if (!res.ok) {
      const reason = (await res.text()).slice(0, 500);
      throw Object.assign(
        new Error(
          `${this.service.name} ${path} failed (${res.status}): ${reason}`,
        ),
        { status: res.status },
      );
    }
    return res.json() as Promise<T>;
  }

  postJson<T>(path: string, body: unknown): Promise<T> {
    const request = this.json<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return maybeBilled(request, wasCutOff);
  }
}

export function chatResult(json: ChatResponse, model: string): GenerateResult {
  const choice = json.choices?.[0];
  const text = choice?.message?.content ?? "";
  return {
    text,
    model,
    noTextReason: text
      ? undefined
      : (choice?.message?.refusal ??
        choice?.finish_reason ??
        "no reason given"),
    usage: json.usage
      ? {
          promptTokens: json.usage.prompt_tokens,
          completionTokens: json.usage.completion_tokens,
          cachedTokens: json.usage.prompt_tokens_details?.cached_tokens,
        }
      : undefined,
  };
}
