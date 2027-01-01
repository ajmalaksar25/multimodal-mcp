import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MaybeBilledError } from "../src/providers/billing.js";
import * as gemini from "../src/providers/gemini.js";

function fakeClient(overrides: Record<string, unknown> = {}) {
  const { files, ...rest } = overrides;
  return {
    models: {
      generateContent: vi.fn().mockResolvedValue({
        text: "hello",
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 5 },
      }),
    },
    files: {
      upload: vi.fn(),
      get: vi.fn(),
      delete: vi.fn().mockResolvedValue({}),
      ...(files as object),
    },
    ...rest,
  } as unknown as Awaited<ReturnType<typeof gemini.getClient>>;
}

describe("gemini provider", () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "mmcp-prov-"));
  });

  afterEach(async () => {
    gemini.setClient("gemini", null);
    gemini.setClient("vertex", null);
    vi.useRealTimers();
    await rm(tmp, { recursive: true, force: true });
  });

  it("routes calls to the requested backend's client", async () => {
    const geminiClient = fakeClient();
    const vertexClient = fakeClient();
    gemini.setClient("gemini", geminiClient);
    gemini.setClient("vertex", vertexClient);

    await gemini.generateText({
      model: "gemini-2.5-flash",
      prompt: "hi",
      backend: "vertex",
    });

    expect(vertexClient.models.generateContent).toHaveBeenCalledOnce();
    expect(geminiClient.models.generateContent).not.toHaveBeenCalled();
  });

  it("generateText maps text and usage via shapeResult", async () => {
    const client = fakeClient();
    gemini.setClient("gemini", client);

    const result = await gemini.generateText({
      model: "gemini-2.5-flash",
      prompt: "hi",
    });

    expect(result.text).toBe("hello");
    expect(result.usage).toEqual({ promptTokens: 3, completionTokens: 5 });
    expect(client.models.generateContent).toHaveBeenCalledOnce();
  });

  it("small files are sent inline as base64, not uploaded", async () => {
    const client = fakeClient();
    gemini.setClient("gemini", client);

    await gemini.analyzeMedia({
      model: "gemini-2.5-flash",
      filePath: "small.png",
      mimeType: "image/png",
      data: new Blob(["tiny-bytes"]),
      prompt: "describe",
    });

    expect(client.files.upload).not.toHaveBeenCalled();
    const callArg = (client.models.generateContent as ReturnType<typeof vi.fn>)
      .mock.calls[0][0];
    const part = callArg.contents[0].parts[0];
    expect(part.inlineData.mimeType).toBe("image/png");
    expect(Buffer.from(part.inlineData.data, "base64").toString()).toBe(
      "tiny-bytes",
    );
  });

  it("large files upload via Files API and poll until ACTIVE", async () => {
    const upload = vi.fn().mockResolvedValue({
      name: "files/abc",
      uri: "gs://x",
      state: "PROCESSING",
    });
    const get = vi
      .fn()
      .mockResolvedValue({ name: "files/abc", uri: "gs://x", state: "ACTIVE" });
    const client = fakeClient({ files: { upload, get } });
    gemini.setClient("gemini", client);

    await gemini.analyzeMedia({
      model: "gemini-2.5-flash",
      filePath: "a.mp4",
      mimeType: "video/mp4",
      data: new Blob(["data"]),
      prompt: "describe",
      inlineThresholdBytes: 0,
    });

    expect(upload).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalled();
    const callArg = (client.models.generateContent as ReturnType<typeof vi.fn>)
      .mock.calls[0][0];
    expect(callArg.contents[0].parts[0].fileData.fileUri).toBe("gs://x");
  }, 10000);

  it("throws when an uploaded file never becomes ACTIVE", async () => {
    const upload = vi
      .fn()
      .mockResolvedValue({ name: "files/abc", uri: "gs://x", state: "FAILED" });
    const client = fakeClient({ files: { upload, get: vi.fn() } });
    gemini.setClient("gemini", client);

    await expect(
      gemini.analyzeMedia({
        model: "gemini-2.5-flash",
        filePath: "a.mp4",
        mimeType: "video/mp4",
        data: new Blob(["data"]),
        prompt: "describe",
        inlineThresholdBytes: 0,
      }),
    ).rejects.toThrow(/ACTIVE/);
  });

  it.each([
    ["inline", { data: new Blob(["v"]) }],
    ["a YouTube link", {}],
  ])("asks for the part and frame rate of a video: %s", async (_how, input) => {
    const generateContent = vi.fn().mockResolvedValue({ text: "ok" });
    gemini.setClient("gemini", fakeClient({ models: { generateContent } }));
    await gemini.analyzeMedia({
      model: "m",
      filePath: "https://youtu.be/x",
      mimeType: "video/mp4",
      prompt: "?",
      clip: { startSec: 12.5, endSec: 14, fps: 24 },
      ...input,
    });
    expect(
      generateContent.mock.calls[0]?.[0].contents[0].parts[0].videoMetadata,
    ).toEqual({ startOffset: "12.5s", endOffset: "14s", fps: 24 });
  });

  it("generateImage writes returned image parts to disk and parses text", async () => {
    const pngB64 = Buffer.from("fake-png").toString("base64");
    const client = fakeClient({
      models: {
        generateContent: vi.fn().mockResolvedValue({
          candidates: [
            {
              content: {
                parts: [
                  { inlineData: { data: pngB64, mimeType: "image/png" } },
                  { text: "here you go" },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 11 },
        }),
      },
    });
    gemini.setClient("gemini", client);

    const result = await gemini.generateImage({
      model: "gemini-2.5-flash-image",
      prompt: "a cat",
      outputDir: tmp,
      filenameFn: (_mime, i) => `out-${i}.png`,
    });

    expect(result.files).toHaveLength(1);
    expect(result.text).toBe("here you go");
    expect(result.usage).toEqual({ promptTokens: 7, completionTokens: 11 });
    const written = await readFile(join(tmp, "out-0.png"));
    expect(written.toString()).toBe("fake-png");
  });

  it("generateImage sends reference images and imageConfig", async () => {
    const refB64 = Buffer.from("ref").toString("base64");
    const client = fakeClient({
      models: {
        generateContent: vi.fn().mockResolvedValue({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      data: Buffer.from("out").toString("base64"),
                      mimeType: "image/png",
                    },
                  },
                ],
              },
            },
          ],
        }),
      },
    });
    gemini.setClient("gemini", client);

    await gemini.generateImage({
      model: "gemini-2.5-flash-image",
      prompt: "make it blue",
      outputDir: tmp,
      filenameFn: (_mime, i) => `edit-${i}.png`,
      inputImages: [{ data: refB64, mimeType: "image/png" }],
      aspectRatio: "16:9",
    });

    const arg = (client.models.generateContent as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(arg.contents[0].parts[0].inlineData.data).toBe(refB64);
    expect(arg.contents[0].parts[1].text).toBe("make it blue");
    expect(arg.config.imageConfig.aspectRatio).toBe("16:9");
  });

  it("validateBackend resolves when models.list succeeds", async () => {
    const list = vi.fn().mockResolvedValue({});
    gemini.setClient("gemini", fakeClient({ models: { list } }));
    await expect(gemini.validateBackend("gemini")).resolves.toBeUndefined();
    expect(list).toHaveBeenCalled();
  });

  it("validateBackend rejects when the API rejects (bad/no credentials)", async () => {
    const list = vi.fn().mockRejectedValue(new Error("401 Unauthorized"));
    gemini.setClient("gemini", fakeClient({ models: { list } }));
    await expect(gemini.validateBackend("gemini")).rejects.toThrow(/401/);
  });

  it("retries a transient 503 then succeeds", async () => {
    const err = new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}');
    const gen = vi
      .fn()
      .mockRejectedValueOnce(err)
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce({
        text: "ok after retry",
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
      });
    gemini.setClient(
      "gemini",
      fakeClient({ models: { generateContent: gen } }),
    );
    const r = await gemini.generateText({
      model: "gemini-2.5-flash",
      prompt: "hi",
    });
    expect(r.text).toBe("ok after retry");
    expect(gen).toHaveBeenCalledTimes(3);
  }, 10000);

  it("does not retry a non-retryable 400", async () => {
    const err = new Error('{"error":{"code":400,"status":"INVALID_ARGUMENT"}}');
    const gen = vi.fn().mockRejectedValue(err);
    gemini.setClient(
      "gemini",
      fakeClient({ models: { generateContent: gen } }),
    );
    await expect(
      gemini.generateText({ model: "gemini-2.5-flash", prompt: "hi" }),
    ).rejects.toThrow(/400/);
    expect(gen).toHaveBeenCalledTimes(1);
  });

  it("generateVideo submits, polls to done, and writes the video", async () => {
    const generateVideos = vi
      .fn()
      .mockResolvedValue({ name: "op/1", done: false });
    const getVideosOperation = vi
      .fn()
      .mockResolvedValueOnce({ name: "op/1", done: false })
      .mockResolvedValueOnce({
        name: "op/1",
        done: true,
        response: {
          generatedVideos: [
            {
              video: {
                videoBytes: Buffer.from("fake-mp4").toString("base64"),
                mimeType: "video/mp4",
              },
            },
          ],
        },
      });
    gemini.setClient(
      "gemini",
      fakeClient({
        models: { generateVideos },
        operations: { getVideosOperation },
      }),
    );

    const result = await gemini.generateVideo({
      model: "veo-3.1-fast-generate-preview",
      prompt: "a wave",
      outputDir: tmp,
      filenameFn: (_mime, i) => `clip-${i}.mp4`,
      durationSec: 4,
      pollIntervalMs: 1,
    });

    expect(generateVideos).toHaveBeenCalledOnce();
    expect(getVideosOperation).toHaveBeenCalledTimes(2);
    expect(result.files).toHaveLength(1);
    expect(result.usage).toEqual({ videoCount: 1, videoSeconds: 4 });
    expect((await readFile(join(tmp, "clip-0.mp4"))).toString()).toBe(
      "fake-mp4",
    );
  }, 10000);

  it("generateVideo says when a failed clip may still be billed", async () => {
    const ask = (operation: object, client: object = {}) => {
      gemini.setClient(
        "gemini",
        fakeClient({
          models: { generateVideos: vi.fn().mockResolvedValue(operation) },
          operations: {
            getVideosOperation: vi.fn().mockRejectedValue(new Error("offline")),
          },
          ...client,
        }),
      );
      return gemini
        .generateVideo({
          model: "veo-3.1-fast-generate-preview",
          prompt: "x",
          outputDir: tmp,
          filenameFn: (_m, i) => `c-${i}.mp4`,
          pollIntervalMs: 1,
        })
        .catch((error) => error);
    };
    expect(await ask({ done: false })).toBeInstanceOf(MaybeBilledError);
    const ready = {
      done: true,
      response: { generatedVideos: [{ video: { uri: "u" } }] },
    };
    const download = vi.fn().mockRejectedValue(new Error("disk full"));
    expect(await ask(ready, { files: { download } })).toBeInstanceOf(
      MaybeBilledError,
    );
    const refused = await ask({ done: true, error: { message: "bad" } });
    expect(refused).toBeInstanceOf(Error);
    expect(refused).not.toBeInstanceOf(MaybeBilledError);
  });

  it("generateVideo throws when the operation returns an error", async () => {
    gemini.setClient(
      "gemini",
      fakeClient({
        models: {
          generateVideos: vi.fn().mockResolvedValue({
            done: true,
            error: { code: 3, message: "bad prompt" },
          }),
        },
        operations: { getVideosOperation: vi.fn() },
      }),
    );
    await expect(
      gemini.generateVideo({
        model: "veo-3.1-fast-generate-preview",
        prompt: "x",
        outputDir: tmp,
        filenameFn: (_m, i) => `c-${i}.mp4`,
        pollIntervalMs: 1,
      }),
    ).rejects.toThrow(/bad prompt/);
  });

  describe("video with Gemini Omni", () => {
    const usage = {
      total_input_tokens: 20,
      total_output_tokens: 23_168,
      total_thought_tokens: 932,
      output_tokens_by_modality: [{ modality: "video", tokens: 23_168 }],
    };
    const uri = "https://generativelanguage.googleapis.com/v1beta/files/ab-1";
    const ask = (more: object = {}) =>
      gemini.generateVideo({
        model: "gemini-omni-1.2-flash",
        prompt: "a wave",
        outputDir: tmp,
        filenameFn: (_mime, i) => `clip-${i}.mp4`,
        pollIntervalMs: 1,
        ...more,
      });

    it("waits for the clip in the Files API and saves it", async () => {
      const create = vi.fn().mockResolvedValue({
        output_video: { uri, mime_type: "video/mp4" },
        usage,
      });
      const get = vi
        .fn()
        .mockResolvedValueOnce({ state: "PROCESSING" })
        .mockResolvedValueOnce({ state: "ACTIVE" });
      const download = vi.fn(({ downloadPath }: { downloadPath: string }) =>
        writeFile(downloadPath, "fake-mp4"),
      );
      gemini.setClient(
        "gemini",
        fakeClient({ interactions: { create }, files: { get, download } }),
      );

      const result = await ask({
        durationSec: 4,
        aspectRatio: "9:16",
        resolution: "720P",
        inputImages: [{ data: "aW1n", mimeType: "image/png" }],
      });

      const [body, options] = create.mock.calls[0] as [object, object];
      expect(body).toEqual({
        model: "gemini-omni-1.2-flash",
        input: [
          { type: "image", data: "aW1n", mime_type: "image/png" },
          { type: "text", text: "a wave" },
        ],
        response_format: {
          type: "video",
          delivery: "uri",
          aspect_ratio: "9:16",
          resolution: "720p",
          duration: "4s",
        },
      });
      expect(options).toMatchObject({ maxRetries: 0 });
      expect(get).toHaveBeenCalledWith({ name: "files/ab-1" });
      expect(result.files).toEqual([
        {
          path: join(tmp, "clip-0.mp4"),
          mimeType: "video/mp4",
          bytes: 8,
          durationSec: 4,
        },
      ]);
      expect(result.usage).toMatchObject({
        promptTokens: 20,
        completionTokens: 24_100,
        videoTokens: 23_168,
      });
    });

    it("says where the paid clip is when the download fails", async () => {
      gemini.setClient(
        "gemini",
        fakeClient({
          interactions: {
            create: vi.fn().mockResolvedValue({ output_video: { uri }, usage }),
          },
          files: {
            get: vi.fn().mockResolvedValue({ state: "ACTIVE" }),
            download: vi.fn().mockRejectedValue(new Error("disk full")),
          },
        }),
      );
      const failed = ask();
      await expect(failed).rejects.toThrow(/files\/ab-1.*disk full/);
      await expect(failed).rejects.toBeInstanceOf(MaybeBilledError);
    });

    it("may be billed for a clip it stopped waiting for", async () => {
      const failWith = (message: string) => {
        const create = vi.fn().mockRejectedValue(new Error(message));
        gemini.setClient("gemini", fakeClient({ interactions: { create } }));
        return ask().catch((error) => error);
      };
      expect(await failWith("Request timed out")).toBeInstanceOf(
        MaybeBilledError,
      );
      expect(await failWith("bad prompt")).not.toBeInstanceOf(MaybeBilledError);
    });

    it("counts what an answer without a clip used", async () => {
      const create = vi.fn().mockResolvedValue({
        output_text: "no",
        usage: { total_input_tokens: 5, total_output_tokens: 30_000 },
      });
      gemini.setClient("gemini", fakeClient({ interactions: { create } }));
      expect((await ask()).usage).toMatchObject({
        completionTokens: 30_000,
        videoTokens: 0,
      });
    });

    it("refuses what the model can't do before paying for it", async () => {
      const create = vi.fn();
      gemini.setClient("gemini", fakeClient({ interactions: { create } }));
      await expect(ask({ n: 2, negativePrompt: "rain" })).rejects.toThrow(
        /negative_prompt.*n \(/,
      );
      expect(create).not.toHaveBeenCalled();
    });
  });

  it("deletes an upload that never becomes ACTIVE", async () => {
    const upload = vi
      .fn()
      .mockResolvedValue({ name: "files/abc", uri: "u", state: "FAILED" });
    const client = fakeClient({ files: { upload } });
    gemini.setClient("gemini", client);
    await expect(
      gemini.analyzeMedia({
        model: "m",
        filePath: "a.mp4",
        mimeType: "video/mp4",
        data: new Blob(["data"]),
        prompt: "describe",
        inlineThresholdBytes: 0,
      }),
    ).rejects.toThrow(/FAILED/);
    expect(client.files.delete).toHaveBeenCalledWith({ name: "files/abc" });
  });

  it("survives a transient error while polling an upload", async () => {
    const file = { name: "files/abc", uri: "u" };
    const get = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("busy"), { status: 503 }))
      .mockResolvedValue({ ...file, state: "ACTIVE" });
    const upload = vi.fn().mockResolvedValue({ ...file, state: "PROCESSING" });
    gemini.setClient("gemini", fakeClient({ files: { upload, get } }));
    const result = await gemini.analyzeMedia({
      model: "m",
      filePath: "a.mp4",
      mimeType: "video/mp4",
      data: new Blob(["data"]),
      prompt: "describe",
      inlineThresholdBytes: 0,
    });
    expect(result.text).toBe("hello");
  }, 10000);

  it("counts thinking tokens as output", async () => {
    const generateContent = vi.fn().mockResolvedValue({
      text: "hi",
      usageMetadata: {
        promptTokenCount: 3,
        candidatesTokenCount: 5,
        thoughtsTokenCount: 700,
      },
    });
    gemini.setClient("gemini", fakeClient({ models: { generateContent } }));
    const result = await gemini.generateText({ model: "m", prompt: "hi" });
    expect(result.usage?.completionTokens).toBe(705);
  });

  it("generateImage skips the model's interim drafts", async () => {
    const image = (data: string) => ({
      inlineData: {
        data: Buffer.from(data).toString("base64"),
        mimeType: "image/png",
      },
    });
    const parts = [{ ...image("draft"), thought: true }, image("final")];
    const generateContent = vi
      .fn()
      .mockResolvedValue({ candidates: [{ content: { parts } }] });
    gemini.setClient("gemini", fakeClient({ models: { generateContent } }));
    const result = await gemini.generateImage({
      model: "m",
      prompt: "a cat",
      outputDir: tmp,
      filenameFn: (_mime, i) => `${i}.png`,
    });
    expect(result.files).toHaveLength(1);
    expect(await readFile(join(tmp, "0.png"), "utf8")).toBe("final");
  });
});
