import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { estimateCost } from "../src/models/model.js";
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

  it("offers only the free models, and no audio or video, which need a balance", async () => {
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
    expect(models[0]?.capabilities).toEqual(["image_understanding", "text"]);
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

  it.each(["openrouter:openai/gpt-6-luna", "openai/gpt-6-luna"])(
    "refuses %s before a call is made",
    async (model) => {
      vi.stubEnv("GEMINI_API_KEY", "");
      const selected = await selectModel({ model, capability: "text" });
      expect(selected).toMatchObject({
        error: expect.stringContaining("limited to its free models"),
      });
    },
  );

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

  it("sends a local image as data and an image URL as it is", async () => {
    const mock = stubFetch(answer("seen"));
    const image = { mimeType: "image/png" };
    await provider.analyzeMedia({
      ...image,
      model: GEMMA,
      filePath: "a.png",
      data: new Blob(["a"]),
      more: [{ ...image, filePath: "https://x.y/b.png" }],
      prompt: "what changed?",
    });
    expect(sent(mock).messages[0].content).toEqual([
      { type: "text", text: "what changed?" },
      { type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } },
      { type: "image_url", image_url: { url: "https://x.y/b.png" } },
    ]);
  });

  it("sends no audio or video, even to a free model", async () => {
    const mock = stubFetch(answer("x"));
    for (const mimeType of ["audio/mpeg", "video/mp4"]) {
      await expect(
        provider.analyzeMedia({
          model: GEMMA,
          filePath: "a",
          mimeType,
          data: new Blob(["a"]),
          prompt: "?",
        }),
      ).rejects.toThrow(/paid balance.*provider "gemini"/);
    }
    expect(mock).not.toHaveBeenCalled();
  });

  it("tries again when the free model it was given is busy", async () => {
    vi.useFakeTimers();
    const busy = { error: { message: "Provider returned error", code: 429 } };
    const mock = vi
      .fn()
      .mockResolvedValueOnce(reply(busy, 429))
      .mockResolvedValueOnce(reply({ ...answer("hello"), model: GEMMA }));
    vi.stubGlobal("fetch", mock);
    try {
      const call = provider.generateText({
        model: "openrouter/free",
        prompt: "hi",
      });
      await vi.runAllTimersAsync();
      expect(await call).toMatchObject({ text: "hello", model: GEMMA });
    } finally {
      vi.useRealTimers();
    }
  });

  it("says why a call failed, without the account's id", async () => {
    stubFetch(
      {
        error: {
          message: "Provider returned error",
          metadata: { raw: "unknown field" },
        },
        user_id: "user_123",
      },
      400,
    );
    await expect(
      provider.generateText({ model: GEMMA, prompt: "hi" }),
    ).rejects.toThrow(
      /failed \(400\): Provider returned error: unknown field$/,
    );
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

  it("defaults to the router that picks a free model", () => {
    const models = [GEMMA, "openrouter/free"].map((id) =>
      provider.describeModel({ id }),
    );
    expect(provider.defaultModel("text", models)?.id).toBe("openrouter/free");
  });
});
