import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Capability, estimateCost } from "../src/models/model.js";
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

  it("reads the account's models and infers capabilities", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        okJson({
          data: [
            { id: "gpt-4o" },
            { id: "gpt-image-2.6-flare" },
            { id: "text-embedding-3-small" },
            { id: "whisper-1" },
            { id: "sora-2" },
          ],
        }),
      ),
    );
    const listed = await provider.discoverModels();
    const cap = (id: string) =>
      listed.map((m) => provider.describeModel(m)).find((m) => m.id === id)
        ?.capabilities;
    expect(cap("gpt-4o")).toEqual(["text", "image_understanding"]);
    expect(cap("gpt-image-2.6-flare")).toEqual(["image_generation"]);
    expect(cap("text-embedding-3-small")).toEqual(["embedding"]);
    expect(cap("sora-2")).toEqual(["video_generation"]);
    expect(cap("whisper-1")).toEqual([]);
  });

  it("throws when the list can't be read, so no stand-in is saved", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 401,
        text: async () => "bad key",
        body: null,
      })),
    );
    await expect(provider.discoverModels()).rejects.toThrow(/401.*bad key/);
  });

  it("takes its defaults from what is on offer", () => {
    const pick = (capability: Capability, ids: string[]) =>
      provider.defaultModel(
        capability,
        ids.map((id) => provider.describeModel({ id })),
      )?.id;
    const chat = ["gpt-4o-mini", "gpt-6-luna", "gpt-6.1-sol"];
    expect(pick("text", chat)).toBe("gpt-6-luna");
    expect(pick("text", ["gpt-4o-mini", "gpt-6.1-sol"])).toBe("gpt-4o-mini");
    expect(
      pick("image_generation", [
        "gpt-image-2",
        "gpt-image-2.5-flare",
        "gpt-image-2.6-flare",
        "gpt-image-2.6-sunburst",
      ]),
    ).toBe("gpt-image-2.6-flare");
    expect(pick("video_generation", chat)).toBeUndefined();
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
            usage: {
              input_tokens: 110,
              input_tokens_details: { text_tokens: 10, image_tokens: 100 },
              output_tokens: 200,
            },
          }),
        ),
      );
      const model = "gpt-image-2.6-flare";
      const result = await provider.generateImage({
        model,
        prompt: "a red circle",
        outputDir: tmp,
        filenameFn: (_mime, i) => `out-${i}.png`,
      });
      expect(result.files).toHaveLength(1);
      expect(result.usage).toEqual({
        promptTokens: 110,
        imageInputTokens: 100,
        completionTokens: 200,
        imageTokens: 200,
      });
      // 10 text in at $5, 100 image in at $8, 200 image out at $30, per 1M.
      expect(
        estimateCost(provider.describeModel({ id: model }), {
          ...result.usage,
          imageCount: 1,
        }),
      ).toBe(0.00685);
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
