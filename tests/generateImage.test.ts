import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readUsage } from "../src/lib/usage.js";
import * as gemini from "../src/providers/gemini.js";
import { handleGenerateImage } from "../src/tools/generateImage.js";

describe("generate_image tool", () => {
  let spy: ReturnType<typeof vi.spyOn>;
  const outDir = join(tmpdir(), `mmcp-imgtest-${process.pid}`);

  beforeEach(() => {
    process.env.MULTIMODAL_MCP_OUTPUT_DIR = outDir;
    spy = vi.spyOn(gemini, "generateImage").mockResolvedValue({
      model: "gemini-2.5-flash-image",
      files: [
        {
          path: "C:/tmp/fake-image-001.png",
          mimeType: "image/png",
          bytes: 12345,
        },
      ],
      text: undefined,
      usage: { promptTokens: 50, completionTokens: 1000 },
    });
  });

  afterEach(async () => {
    spy.mockRestore();
    delete process.env.MULTIMODAL_MCP_OUTPUT_DIR;
    await rm(outDir, { recursive: true, force: true });
  });

  it("calls provider with prompt and default model", async () => {
    await handleGenerateImage({ prompt: "a cat in a hat" });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "a cat in a hat",
        model: "gemini-3.1-flash-lite-image",
      }),
    );
  });

  it("rejects paid model without confirm_paid", async () => {
    const result = await handleGenerateImage({
      prompt: "a cat",
      model: "nano-banana-pro-preview",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/confirm_paid/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("allows paid model with confirm_paid: true", async () => {
    spy.mockResolvedValueOnce({
      model: "nano-banana-pro-preview",
      files: [
        {
          path: "C:/tmp/fake-pro-image.png",
          mimeType: "image/png",
          bytes: 9999,
        },
      ],
      usage: { promptTokens: 50, completionTokens: 2000 },
    });
    const result = await handleGenerateImage({
      prompt: "a cat",
      model: "nano-banana-pro-preview",
      confirm_paid: true,
    });
    expect(result.isError).toBeUndefined();
    expect(spy).toHaveBeenCalled();
  });

  it("returns isError when model returns no image", async () => {
    spy.mockResolvedValueOnce({
      model: "gemini-2.5-flash-image",
      files: [],
      text: "I cannot generate that image.",
      usage: { promptTokens: 50, completionTokens: 10 },
    });
    const result = await handleGenerateImage({
      prompt: "something disallowed",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/no image data/i);
  });

  it("returns saved paths in structuredContent", async () => {
    const result = await handleGenerateImage({ prompt: "a cat" });
    expect(result.structuredContent?.files).toEqual([
      {
        path: "C:/tmp/fake-image-001.png",
        mimeType: "image/png",
        bytes: 12345,
      },
    ]);
    expect(result.content[0]?.text).toContain("C:/tmp/fake-image-001.png");
  });

  it("gates an unknown model id behind confirm_paid (unverifiable cost)", async () => {
    const result = await handleGenerateImage({
      prompt: "test",
      model: "fake-vendor-model",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/confirm_paid/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("allows an unknown model id once confirm_paid is set", async () => {
    spy.mockResolvedValueOnce({
      model: "fake-vendor-model",
      files: [{ path: "x.png", mimeType: "image/png", bytes: 1 }],
    });
    const result = await handleGenerateImage({
      prompt: "test",
      model: "fake-vendor-model",
      confirm_paid: true,
    });
    expect(result.isError).toBeUndefined();
    expect(spy).toHaveBeenCalled();
  });

  it("loads input_images and passes them for image-to-image", async () => {
    const refPath = join(tmpdir(), `mmcp-ref-${process.pid}.png`);
    await writeFile(refPath, Buffer.from("ref-bytes"));
    try {
      await handleGenerateImage({
        prompt: "make it night",
        input_images: [refPath],
        aspect_ratio: "16:9",
      });
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          inputImages: [
            {
              data: Buffer.from("ref-bytes").toString("base64"),
              mimeType: "image/png",
            },
          ],
          aspectRatio: "16:9",
        }),
      );
    } finally {
      await rm(refPath, { force: true });
    }
  });

  it("errors when an input image is missing", async () => {
    const result = await handleGenerateImage({
      prompt: "x",
      input_images: ["Z:/nope.png"],
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/not found/i);
    expect(spy).not.toHaveBeenCalled();
  });

  it("logs a call that returned no image, since its input is billed", async () => {
    const home = await mkdtemp(join(tmpdir(), "mmcp-noimg-"));
    vi.stubEnv("MULTIMODAL_MCP_HOME", home);
    vi.stubEnv("MULTIMODAL_MCP_NO_USAGE_LOG", "");
    try {
      spy.mockResolvedValueOnce({
        model: "gemini-2.5-flash-image",
        files: [],
        usage: { promptTokens: 1000, completionTokens: 0 },
      });
      await handleGenerateImage({
        prompt: "x",
        model: "gemini-2.5-flash-image",
      });
      expect(await readUsage()).toMatchObject([
        { tool: "generate_image", imageCount: 0, costUsd: 0.0003 },
      ]);
    } finally {
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "finds an unwritable output folder before paying for the image",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "mmcp-ro-"));
      await chmod(dir, 0o500);
      try {
        const result = await handleGenerateImage({
          prompt: "x",
          output_dir: dir,
        });
        expect(result.isError).toBe(true);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
