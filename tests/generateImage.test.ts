import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as gemini from "../src/providers/gemini.js";
import { handleGenerateImage } from "../src/tools/generateImage.js";

describe("generate_image tool", () => {
  let spy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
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
    // Clean any directories the tool may have created during default-output-dir tests
    await rm(".multimodal-mcp", { recursive: true, force: true });
  });

  it("calls provider with prompt and default model", async () => {
    await handleGenerateImage({ prompt: "a cat in a hat" });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "a cat in a hat",
        model: "gemini-2.5-flash-image",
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

  it("rejects unknown explicit model from non-gemini provider gracefully", async () => {
    // unknown model in registry -> falls through, provider call attempted (mocked)
    // we only assert no crash and no special pre-flight failure
    spy.mockResolvedValueOnce({
      model: "fake-vendor-model",
      files: [
        { path: "x.png", mimeType: "image/png", bytes: 1 },
      ],
    });
    const result = await handleGenerateImage({
      prompt: "test",
      model: "fake-vendor-model",
    });
    expect(result.isError).toBeUndefined();
  });
});
