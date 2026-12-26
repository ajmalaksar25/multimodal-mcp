import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as gemini from "../src/providers/gemini.js";
import { handleGenerateVideo } from "../src/tools/generateVideo.js";

describe("generate_video tool", () => {
  let spy: ReturnType<typeof vi.spyOn>;
  const outDir = join(tmpdir(), `mmcp-vidtest-${process.pid}`);

  beforeEach(() => {
    process.env.MULTIMODAL_MCP_OUTPUT_DIR = outDir;
    spy = vi.spyOn(gemini, "generateVideo").mockResolvedValue({
      model: "gemini-omni-1.2-flash",
      status: "complete",
      files: [
        {
          path: "C:/tmp/clip-0.mp4",
          mimeType: "video/mp4",
          bytes: 123456,
          durationSec: 4,
        },
      ],
      usage: {
        promptTokens: 20,
        completionTokens: 24_100,
        videoTokens: 23_168,
        videoCount: 1,
        videoSeconds: 4,
      },
    });
  });

  afterEach(async () => {
    spy.mockRestore();
    delete process.env.MULTIMODAL_MCP_OUTPUT_DIR;
    await rm(outDir, { recursive: true, force: true });
  });

  it("gates the paid default model behind confirm_paid", async () => {
    const result = await handleGenerateVideo({ prompt: "a wave crashing" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/confirm_paid/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("generates once confirm_paid is set, returning the saved path", async () => {
    const result = await handleGenerateVideo({
      prompt: "a wave crashing",
      confirm_paid: true,
      duration_sec: 4,
    });
    expect(result.isError).toBeUndefined();
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "a wave crashing",
        model: "gemini-omni-1.2-flash",
        durationSec: 4,
      }),
    );
    expect(result.structuredContent?.provider).toBe("gemini");
    expect(result.content[0]?.text).toContain("C:/tmp/clip-0.mp4");
    // 20 in at $1.50, 23,168 video at $12 and 932 thinking at $9, per 1M.
    expect(result.structuredContent?.cost_usd).toBe(0.286434);
  });

  it("reports when the model returns no video (e.g. safety filter)", async () => {
    spy.mockResolvedValueOnce({
      model: "gemini-omni-1.2-flash",
      status: "complete",
      files: [],
    });
    const result = await handleGenerateVideo({
      prompt: "disallowed",
      confirm_paid: true,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/no video/i);
  });
});
