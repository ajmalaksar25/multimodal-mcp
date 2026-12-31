import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INLINE_BYTES } from "../src/lib/media.js";
import { type Capability, estimateCost } from "../src/models/model.js";
import {
  forgetModelsInMemory,
  mayBePaid,
  priceLabel,
  selectModel,
} from "../src/models/registry.js";
import { OpenRouterProvider } from "../src/providers/openrouter.js";

const GEMMA = "google/gemma-4-31b-it:free";

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

function stubFetch(body: unknown, status = 200) {
  const mock = vi.fn(async (_url: string, _init?: RequestInit) =>
    reply(body, status),
  );
  vi.stubGlobal("fetch", mock);
  return mock;
}

const sent = (mock: ReturnType<typeof stubFetch>) =>
  JSON.parse(mock.mock.calls[0]?.[1]?.body as string);

const answer = (content: string) => ({ choices: [{ message: { content } }] });

describe("OpenRouterProvider", () => {
  const provider = new OpenRouterProvider();

  beforeEach(() => vi.stubEnv("OPENROUTER_API_KEY", "test-key"));

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    forgetModelsInMemory();
  });

  it("offers only the free models, with what each can take", async () => {
    const inputs = (...input_modalities: string[]) => ({
      architecture: { input_modalities },
    });
    stubFetch({
      data: [
        { id: GEMMA, name: "Gemma", ...inputs("image", "text", "video") },
        { id: "google/gemma-4-31b-it", ...inputs("text") },
        { id: "~z-ai/glm-latest:free", ...inputs("text") },
        { id: "openrouter/free", ...inputs("text", "image") },
      ],
    });
    const listed = await provider.discoverModels();
    const models = listed.map((m) => provider.describeModel(m));
    expect(models.map((m) => m.id)).toEqual([GEMMA, "openrouter/free"]);
    expect(models[0]?.capabilities).toEqual([
      "image_understanding",
      "text",
      "video_understanding",
    ]);
  });

  it("counts a free call as $0, not as unknown", () => {
    const model = provider.describeModel({ id: GEMMA });
    const usage = { promptTokens: 9, cachedTokens: 3, completionTokens: 5 };
    expect(estimateCost(model, usage)).toBe(0);
    expect(mayBePaid(model)).toBe(false);
    expect(priceLabel(model)).toBe("free");
  });

  it("never calls a model that costs money", async () => {
    const mock = stubFetch(answer("hi"));
    await expect(
      provider.generateText({ model: "openai/gpt-6-luna", prompt: "hi" }),
    ).rejects.toThrow(/limited to its free models/);
    expect(mock).not.toHaveBeenCalled();
  });

  it.each([
    "openrouter:openai/gpt-6-luna",
    "openai/gpt-6-luna",
  ])("refuses %s before a call is made", async (model) => {
    vi.stubEnv("GEMINI_API_KEY", "");
    const selected = await selectModel({ model, capability: "text" });
    expect(selected).toMatchObject({
      error: expect.stringContaining("limited to its free models"),
    });
  });

  it("caps the price at zero in every request", async () => {
    const mock = stubFetch({ ...answer("hello"), model: GEMMA });
    const result = await provider.generateText({
      model: "openrouter/free",
      system: "Be brief.",
      prompt: "hi",
      maxOutputTokens: 50,
    });
    expect(result).toMatchObject({ text: "hello", model: GEMMA });
    expect(sent(mock)).toEqual({
      model: "openrouter/free",
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "hi" },
      ],
      max_tokens: 50,
      provider: { max_price: { prompt: 0, completion: 0 } },
    });
  });

  it.each([
    [
      "image/png",
      { type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } },
    ],
    [
      "video/quicktime",
      { type: "video_url", video_url: { url: "data:video/mov;base64,YQ==" } },
    ],
    [
      "audio/mpeg",
      { type: "input_audio", input_audio: { data: "YQ==", format: "mp3" } },
    ],
    [
      "audio/wav",
      { type: "input_audio", input_audio: { data: "YQ==", format: "wav" } },
    ],
  ])("sends %s the way OpenRouter takes it", async (mimeType, part) => {
    const mock = stubFetch(answer("seen"));
    await provider.analyzeMedia({
      model: GEMMA,
      filePath: "a",
      mimeType,
      data: new Blob(["a"]),
      prompt: "what is it?",
    });
    expect(sent(mock).messages[0].content).toEqual([
      { type: "text", text: "what is it?" },
      part,
    ]);
  });

  it("sends nothing for an audio URL or files that are too large", async () => {
    const mock = stubFetch(answer("x"));
    const media = { model: GEMMA, filePath: "https://x.y/a.mp3", prompt: "?" };
    await expect(
      provider.analyzeMedia({ ...media, mimeType: "audio/mpeg" }),
    ).rejects.toThrow(/not a URL/);
    const half = new Blob([new Uint8Array(INLINE_BYTES / 2 + 1)]);
    const video = { filePath: "a.mp4", mimeType: "video/mp4", data: half };
    await expect(
      provider.analyzeMedia({ ...media, ...video, more: [video] }),
    ).rejects.toThrow(/up to 18 MB/);
    expect(mock).not.toHaveBeenCalled();
  });

  it.each([
    [{ error: { code: 502, message: "host is down" } }],
    [{ choices: [{ error: { code: 502, message: "host is down" } }] }],
  ])("reports an error that comes inside a 200 response", async (body) => {
    stubFetch(body);
    await expect(
      provider.generateText({ model: GEMMA, prompt: "hi" }),
    ).rejects.toThrow(/failed \(502\): host is down/);
  });

  it("checks the key where one is needed: the model list takes none", async () => {
    const mock = stubFetch({ error: { message: "No auth" } }, 401);
    await expect(provider.validate()).rejects.toThrow(/401/);
    expect(mock.mock.calls[0]?.[0]).toMatch(/\/key$/);
  });

  it("has a default for each kind of media that is on offer", () => {
    const omni = "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free";
    const models = [omni, GEMMA].map((id) => provider.describeModel({ id }));
    const pick = (capability: Capability) =>
      provider.defaultModel(capability, models)?.id;
    expect(pick("image_understanding")).toBe(GEMMA);
    expect(pick("audio_understanding")).toBe(omni);
    expect(pick("image_generation")).toBeUndefined();
  });
});
