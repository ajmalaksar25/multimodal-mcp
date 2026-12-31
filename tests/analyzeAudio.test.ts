import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as gemini from "../src/providers/gemini.js";
import { handleAnalyzeAudio } from "../src/tools/analyzeAudio.js";
import { MP3, WAV } from "./fixtures.js";

describe("analyze_audio tool", () => {
  let spy: ReturnType<typeof vi.spyOn>;
  let tempPath: string;
  const cleanup: string[] = [];

  beforeEach(() => {
    spy = vi.spyOn(gemini, "analyzeMedia").mockResolvedValue({
      text: "transcribed: hello world",
      model: "gemini-2.5-flash",
      usage: { promptTokens: 100, completionTokens: 5 },
    });
    tempPath = join(tmpdir(), `mmcp-test-${Date.now()}.mp3`);
    writeFileSync(tempPath, MP3);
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
    await handleAnalyzeAudio({ audio: tempPath });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: tempPath,
        mimeType: "audio/mpeg",
      }),
    );
  });

  it("uses default transcription prompt when none provided", async () => {
    await handleAnalyzeAudio({ audio: tempPath });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining("Transcribe"),
      }),
    );
  });

  it("passes through explicit prompt", async () => {
    await handleAnalyzeAudio({
      audio: tempPath,
      prompt: "Summarize the speaker's tone in one sentence.",
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "Summarize the speaker's tone in one sentence.",
      }),
    );
  });

  it("returns isError when file is missing", async () => {
    const result = await handleAnalyzeAudio({
      audio: "Z:/does-not-exist.mp3",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/not found/i);
  });

  it("returns isError on unknown extension when mime_type not provided", async () => {
    const noExtPath = join(tmpdir(), `mmcp-noext-${Date.now()}.bin`);
    writeFileSync(noExtPath, Buffer.from("data"));
    cleanup.push(noExtPath);
    const result = await handleAnalyzeAudio({ audio: noExtPath });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/mime type/i);
  });

  it("respects mime_type override on unknown extension", async () => {
    const noExtPath = join(tmpdir(), `mmcp-override-${Date.now()}.bin`);
    writeFileSync(noExtPath, WAV);
    cleanup.push(noExtPath);
    await handleAnalyzeAudio({ audio: noExtPath, mime_type: "audio/wav" });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: "audio/wav" }),
    );
  });

  it("returns provider text in content and full output in structuredContent", async () => {
    const result = await handleAnalyzeAudio({ audio: tempPath });
    expect(result.content[0]?.text).toBe("transcribed: hello world");
    expect(result.structuredContent?.model).toBe("gemini-2.5-flash");
    expect(result.structuredContent?.mime_type).toBe("audio/mpeg");
    expect(result.structuredContent?.text).toBe("transcribed: hello world");
    expect(result.isError).toBeUndefined();
  });
});
