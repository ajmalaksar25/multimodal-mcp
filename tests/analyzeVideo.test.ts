import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as gemini from "../src/providers/gemini.js";
import { handleAnalyzeVideo } from "../src/tools/analyzeVideo.js";
import { MP4, WEBM } from "./fixtures.js";

describe("analyze_video tool", () => {
  let spy: ReturnType<typeof vi.spyOn>;
  let tempPath: string;
  const cleanup: string[] = [];

  beforeEach(() => {
    spy = vi.spyOn(gemini, "analyzeMedia").mockResolvedValue({
      text: "described: a fake video clip",
      model: "gemini-2.5-flash",
      usage: { promptTokens: 5000, completionTokens: 200 },
    });
    tempPath = join(tmpdir(), `mmcp-vid-${Date.now()}.mp4`);
    writeFileSync(tempPath, MP4);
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
    await handleAnalyzeVideo({ video: tempPath });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: tempPath,
        mimeType: "video/mp4",
      }),
    );
  });

  it("zooms into a part of the video", async () => {
    await handleAnalyzeVideo({
      video: tempPath,
      start_sec: 12.5,
      end_sec: 14,
      fps: 24,
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        clip: { startSec: 12.5, endSec: 14, fps: 24 },
      }),
    );
  });

  it("refuses a part that ends before it starts, without a call", async () => {
    const result = await handleAnalyzeVideo({
      video: tempPath,
      start_sec: 9,
      end_sec: 3,
    });
    expect(result).toMatchObject({ isError: true });
    expect(spy).not.toHaveBeenCalled();
  });

  it("uses default scene-description prompt when none provided", async () => {
    await handleAnalyzeVideo({ video: tempPath });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining("scenes"),
      }),
    );
  });

  it("passes through explicit prompt", async () => {
    await handleAnalyzeVideo({
      video: tempPath,
      prompt: "Just transcribe the speech, nothing else.",
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "Just transcribe the speech, nothing else.",
      }),
    );
  });

  it("returns isError when file is missing", async () => {
    const result = await handleAnalyzeVideo({
      video: "Z:/does-not-exist.mp4",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/not found/i);
  });

  it("returns isError on unknown extension when mime_type not provided", async () => {
    const noExtPath = join(tmpdir(), `mmcp-vid-noext-${Date.now()}.bin`);
    writeFileSync(noExtPath, Buffer.from("data"));
    cleanup.push(noExtPath);
    const result = await handleAnalyzeVideo({ video: noExtPath });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/mime type/i);
  });

  it("respects mime_type override on unknown extension", async () => {
    const noExtPath = join(tmpdir(), `mmcp-vid-override-${Date.now()}.bin`);
    writeFileSync(noExtPath, WEBM);
    cleanup.push(noExtPath);
    await handleAnalyzeVideo({ video: noExtPath, mime_type: "video/webm" });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: "video/webm" }),
    );
  });

  it("returns provider text in content and full output in structuredContent", async () => {
    const result = await handleAnalyzeVideo({ video: tempPath });
    expect(result.content[0]?.text).toBe("described: a fake video clip");
    expect(result.structuredContent?.model).toBe("gemini-2.5-flash");
    expect(result.structuredContent?.mime_type).toBe("video/mp4");
    expect(result.isError).toBeUndefined();
  });
});
