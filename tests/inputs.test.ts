import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cmdAnalyze } from "../src/cli.js";
import * as gemini from "../src/providers/gemini.js";
import { createServer } from "../src/server.js";
import { handleAnalyzeImage } from "../src/tools/analyzeImage.js";
import { handleAnalyzeVideo } from "../src/tools/analyzeVideo.js";
import { JPEG } from "./fixtures.js";

const YOUTUBE = "https://www.youtube.com/watch?v=abc";
const PHOTO = "https://example.com/a.png?sig=1";

let tmp: string;
let local: string;
let generate: ReturnType<typeof vi.fn>;
let files: Record<"upload" | "get" | "delete", ReturnType<typeof vi.fn>>;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "mmcp-in-"));
  local = join(tmp, "b.jpg");
  await writeFile(local, JPEG);
  generate = vi.fn().mockResolvedValue({ text: "seen" });
  files = {
    upload: vi
      .fn()
      .mockResolvedValue({ name: "files/a", uri: "u", state: "ACTIVE" }),
    get: vi.fn(),
    delete: vi.fn().mockResolvedValue({}),
  };
  const client = {
    models: { generateContent: generate },
    files,
  } as unknown as Awaited<ReturnType<typeof gemini.getClient>>;
  gemini.setClient("gemini", client);
  gemini.setClient("vertex", client);
});

afterEach(async () => {
  vi.restoreAllMocks();
  gemini.setClient("gemini", null);
  gemini.setClient("vertex", null);
  await rm(tmp, { recursive: true, force: true });
});

const sentParts = () => generate.mock.calls[0]?.[0].contents[0].parts;

describe("URL inputs", () => {
  it("hands an http URL to the API without fetching it", async () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    const result = await handleAnalyzeImage({ image: PHOTO });
    expect(sentParts()[0]).toEqual({
      fileData: { fileUri: PHOTO, mimeType: "image/png" },
    });
    expect(result.structuredContent).toMatchObject({
      file_path: PHOTO,
      mime_type: "image/png",
    });
    expect(result.structuredContent).not.toHaveProperty(
      "files",
      expect.anything(),
    );
    expect(fetched).not.toHaveBeenCalled();
    expect(files.upload).not.toHaveBeenCalled();
  });

  it("sends a YouTube link as video", async () => {
    for (const url of [YOUTUBE, "https://youtu.be/abc"]) {
      generate.mockClear();
      await handleAnalyzeVideo({ video: url });
      expect(sentParts()[0]).toEqual({
        fileData: { fileUri: url, mimeType: "video/mp4" },
      });
    }
  });

  it("takes mime_type for a URL with no extension", async () => {
    const image = "https://example.com/photo";
    const without = await handleAnalyzeImage({ image });
    expect(without.content[0]?.text).toContain("mime_type");
    await handleAnalyzeImage({ image, mime_type: "image/webp" });
    expect(sentParts()[0].fileData.mimeType).toBe("image/webp");
  });

  it("reports what Vertex says about a URL it won't take", async () => {
    generate.mockRejectedValue(
      Object.assign(new Error("Cannot fetch content from the URL."), {
        status: 400,
      }),
    );
    const result = await handleAnalyzeImage({
      image: PHOTO,
      backend: "vertex",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "analyze_image failed (URL input, vertex backend): Cannot fetch content from the URL.",
    );
  });
});

describe("several files in one question", () => {
  it("sends them all, in order, in one request", async () => {
    const result = await handleAnalyzeImage({
      image: [local, PHOTO],
      prompt: "compare",
    });
    expect(generate).toHaveBeenCalledOnce();
    expect(sentParts()).toEqual([
      { inlineData: { data: JPEG.toString("base64"), mimeType: "image/jpeg" } },
      { fileData: { fileUri: PHOTO, mimeType: "image/png" } },
      { text: "compare" },
    ]);
    expect(result.structuredContent).toMatchObject({
      file_path: local,
      files: [
        { file_path: local, mime_type: "image/jpeg" },
        { file_path: PHOTO, mime_type: "image/png" },
      ],
    });
  });

  it("names the missing file", async () => {
    const result = await handleAnalyzeImage({
      image: [local, join(tmp, "gone.png")],
    });
    expect(result.content[0]?.text).toContain("gone.png");
    expect(generate).not.toHaveBeenCalled();
  });

  it("uploads what no longer fits inline, then deletes every upload", async () => {
    generate.mockRejectedValue(Object.assign(new Error("no"), { status: 400 }));
    await expect(
      gemini.analyzeMedia({
        model: "m",
        filePath: local,
        mimeType: "image/jpeg",
        more: [
          { filePath: local, mimeType: "image/jpeg" },
          { filePath: local, mimeType: "image/jpeg" },
        ],
        prompt: "p",
        inlineThresholdBytes: JPEG.length + 2,
      }),
    ).rejects.toThrow("no");
    expect(files.upload).toHaveBeenCalledTimes(2);
    expect(files.delete).toHaveBeenCalledTimes(2);
  });

  it("is accepted by the MCP server, as is a single path", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer().connect(a);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(b);
    await client.listTools();
    for (const image of [local, [local, PHOTO]]) {
      const result = await client.callTool({
        name: "analyze_image",
        arguments: { image },
      });
      expect(result.isError).toBeUndefined();
    }
    await client.close();
  });

  it("works from the CLI", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await cmdAnalyze([YOUTUBE], {} as never);
    expect(sentParts()[0].fileData.fileUri).toBe(YOUTUBE);
    generate.mockClear();
    await cmdAnalyze([local, PHOTO], {} as never);
    expect(sentParts()).toHaveLength(3);
  });
});
