import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as gemini from "../src/providers/gemini.js";
import { handleAnalyzeImage } from "../src/tools/analyzeImage.js";
import { JPEG, PNG } from "./fixtures.js";

describe("analyze_image tool", () => {
  let spy: ReturnType<typeof vi.spyOn>;
  let tempPath: string;
  const cleanup: string[] = [];

  beforeEach(() => {
    spy = vi.spyOn(gemini, "analyzeMedia").mockResolvedValue({
      text: "described: a fake image",
      model: "gemini-2.5-flash",
      usage: { promptTokens: 50, completionTokens: 8 },
    });
    tempPath = join(tmpdir(), `mmcp-img-${Date.now()}.png`);
    writeFileSync(tempPath, PNG);
    cleanup.push(tempPath);
  });

  afterEach(() => {
    spy.mockRestore();
    for (const p of cleanup) {
      if (existsSync(p)) unlinkSync(p);
    }
    cleanup.length = 0;
  });

  it("calls provider with detected mime type", async () => {
    await handleAnalyzeImage({ image: tempPath });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: tempPath,
        mimeType: "image/png",
      }),
    );
  });

  it("uses default description prompt when none provided", async () => {
    await handleAnalyzeImage({ image: tempPath });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining("Describe"),
      }),
    );
  });

  it("passes through explicit prompt", async () => {
    await handleAnalyzeImage({
      image: tempPath,
      prompt: "What text do you see?",
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "What text do you see?",
      }),
    );
  });

  it("returns isError when file is missing", async () => {
    const result = await handleAnalyzeImage({
      image: "Z:/does-not-exist.png",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/not found/i);
  });

  it("returns isError on unknown extension when mime_type not provided", async () => {
    const noExtPath = join(tmpdir(), `mmcp-img-noext-${Date.now()}.bin`);
    writeFileSync(noExtPath, Buffer.from("data"));
    cleanup.push(noExtPath);
    const result = await handleAnalyzeImage({ image: noExtPath });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/mime type/i);
  });

  it("respects mime_type override on unknown extension", async () => {
    const noExtPath = join(tmpdir(), `mmcp-img-override-${Date.now()}.bin`);
    writeFileSync(noExtPath, JPEG);
    cleanup.push(noExtPath);
    await handleAnalyzeImage({ image: noExtPath, mime_type: "image/jpeg" });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: "image/jpeg" }),
    );
  });

  it("returns provider text in content and full output in structuredContent", async () => {
    const result = await handleAnalyzeImage({ image: tempPath });
    expect(result.content[0]?.text).toBe("described: a fake image");
    expect(result.structuredContent?.model).toBe("gemini-2.5-flash");
    expect(result.structuredContent?.mime_type).toBe("image/png");
    expect(result.isError).toBeUndefined();
  });
});
