import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAIProvider } from "../src/providers/openai.js";

// A fetch stub that returns the given JSON with an ok response.
function okJson(body: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
    body: null,
  } as unknown as Response;
}

describe("OpenAIProvider", () => {
  let provider: OpenAIProvider;

  beforeEach(() => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    provider = new OpenAIProvider();
  });

  afterEach(() => {
    process.env.OPENAI_API_KEY = "";
    process.env.MULTIMODAL_MCP_OFFLINE = "1";
    vi.unstubAllGlobals();
  });

  it("lists the static catalog when offline", async () => {
    const models = await provider.listModels();
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((m) => m.provider === "openai")).toBe(true);
    expect(models.map((m) => m.id)).toContain("gpt-image-1");
  });

  it("discovers live models and infers capabilities", async () => {
    process.env.MULTIMODAL_MCP_OFFLINE = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        okJson({
          data: [
            { id: "gpt-4o" },
            { id: "gpt-image-1" },
            { id: "text-embedding-3-small" },
            { id: "whisper-1" },
            { id: "sora-2" },
          ],
        }),
      ),
    );
    const models = await provider.listModels();
    const cap = (id: string) =>
      models.find((m) => m.id === id)?.capabilities ?? [];
    expect(cap("gpt-4o")).toEqual(["text", "image_understanding"]);
    expect(cap("gpt-image-1")).toEqual(["image_generation"]);
    expect(cap("text-embedding-3-small")).toEqual(["embedding"]);
    expect(cap("sora-2")).toEqual(["video_generation"]);
    expect(cap("whisper-1")).toEqual([]);
  });

  it("falls back to the catalog when discovery fails", async () => {
    process.env.MULTIMODAL_MCP_OFFLINE = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 500,
        json: async () => ({}),
        text: async () => "boom",
        body: null,
      })),
    );
    const models = await provider.listModels();
    expect(models.map((m) => m.id)).toContain("gpt-4o-mini");
  });

  it("curates cheap defaults", () => {
    expect(provider.defaultModelId("text")).toBe("gpt-4o-mini");
    expect(provider.defaultModelId("image_generation")).toBe("gpt-image-1");
  });

  it("generateText posts to chat/completions and shapes the result", async () => {
    const fetchMock = vi.fn(async () =>
      okJson({
        choices: [{ message: { content: "hi there" } }],
        usage: { prompt_tokens: 4, completion_tokens: 2 },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await provider.generateText({
      model: "gpt-4o-mini",
      prompt: "hi",
    });
    expect(result.text).toBe("hi there");
    expect(result.usage).toEqual({ promptTokens: 4, completionTokens: 2 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/chat\/completions$/);
    expect(JSON.parse(init.body as string).model).toBe("gpt-4o-mini");
  });

  it("analyzes several images in one request, handing URLs over as they are", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "mmcp-oai-"));
    try {
      const local = join(tmp, "a.png");
      await writeFile(local, "12345");
      const fetchMock = vi.fn(async () =>
        okJson({ choices: [{ message: { content: "seen" } }] }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const url = "https://example.com/b.png";
      await provider.analyzeMedia({
        model: "gpt-4o-mini",
        filePath: local,
        mimeType: "image/png",
        more: [{ filePath: url, mimeType: "image/png" }],
        prompt: "compare",
      });
      expect(fetchMock).toHaveBeenCalledOnce();
      const [, init] = fetchMock.mock.calls[0] as unknown as [
        string,
        RequestInit,
      ];
      expect(JSON.parse(init.body as string).messages[0].content).toEqual([
        { type: "text", text: "compare" },
        {
          type: "image_url",
          image_url: { url: "data:image/png;base64,MTIzNDU=" },
        },
        { type: "image_url", image_url: { url } },
      ]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("says why there is no text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        okJson({
          choices: [{ message: { content: null }, finish_reason: "length" }],
        }),
      ),
    );
    const result = await provider.generateText({ model: "m", prompt: "hi" });
    expect(result.noTextReason).toBe("length");
  });

  it("generateImage writes returned b64 images to disk", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "mmcp-oai-"));
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          okJson({
            data: [{ b64_json: Buffer.from("fake-png").toString("base64") }],
            usage: { input_tokens: 10, output_tokens: 200 },
          }),
        ),
      );
      const result = await provider.generateImage({
        model: "gpt-image-1",
        prompt: "a red circle",
        outputDir: tmp,
        filenameFn: (_mime, i) => `out-${i}.png`,
      });
      expect(result.files).toHaveLength(1);
      expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 200 });
      expect((await readFile(join(tmp, "out-0.png"))).toString()).toBe(
        "fake-png",
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("validate throws on a rejected key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 401,
        json: async () => ({}),
        text: async () => "Unauthorized",
        body: null,
      })),
    );
    await expect(provider.validate()).rejects.toThrow(/401/);
  });
});
