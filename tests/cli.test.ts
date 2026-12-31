import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  asBackend,
  cmdModels,
  cmdStats,
  fmtUsd,
  makePrompter,
} from "../src/cli.js";

// cmdStats/cmdModels take the parseArgs `values` object; pass a minimal cast.
const values = (over: Record<string, unknown> = {}) =>
  over as Parameters<typeof cmdStats>[0];

describe("fmtUsd", () => {
  it("formats tiny, sub-$1, and >=$1 amounts", () => {
    expect(fmtUsd(0)).toBe("$0.0000");
    expect(fmtUsd(0.00005)).toBe("<$0.0001");
    expect(fmtUsd(0.5)).toBe("$0.5000");
    expect(fmtUsd(12.5)).toBe("$12.50");
  });
});

describe("asBackend", () => {
  it("accepts valid backends and undefined", () => {
    expect(asBackend("gemini")).toBe("gemini");
    expect(asBackend("vertex")).toBe("vertex");
    expect(asBackend(undefined)).toBeUndefined();
  });

  it("throws and sets exit code on an invalid backend", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const prev = process.exitCode;
    expect(() => asBackend("nope")).toThrow();
    expect(process.exitCode).toBe(1);
    process.exitCode = prev; // don't leave the runner in a failing state
    err.mockRestore();
  });
});

describe("cmdModels", () => {
  it("prints model rows and a count footer", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await cmdModels(values({ capability: "image_generation" }));
    const out = log.mock.calls.map((c) => c[0]).join("\n");
    expect(out).toContain("gemini-2.5-flash-image");
    expect(out).toMatch(/\d+ models/);
    log.mockRestore();
  });
});

describe("cmdStats", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "mmcp-cli-"));
    process.env.MULTIMODAL_MCP_HOME = home;
  });

  afterEach(async () => {
    delete process.env.MULTIMODAL_MCP_HOME;
    await rm(home, { recursive: true, force: true });
  });

  it("reports the empty state", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await cmdStats(values());
    expect(log.mock.calls.map((c) => c[0]).join("\n")).toContain(
      "No usage logged yet.",
    );
    log.mockRestore();
  });

  it("summarizes a seeded log with --by-day", async () => {
    await writeFile(
      join(home, "usage.jsonl"),
      [
        '{"ts":"2026-06-20T09:00:00.000Z","tool":"generate_image","model":"gemini-2.5-flash-image","backend":"gemini","promptTokens":50,"imageCount":1,"costUsd":0.039}',
        '{"ts":"2026-06-21T09:00:00.000Z","tool":"generate_text","model":"gemini-2.5-flash","backend":"gemini","promptTokens":20,"completionTokens":200,"costUsd":0.0005}',
      ].join("\n"),
      "utf8",
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await cmdStats(values({ "by-day": true }));
    const out = log.mock.calls.map((c) => c[0]).join("\n");
    expect(out).toContain("2 calls");
    expect(out).toContain("gemini-2.5-flash-image");
    expect(out).toContain("By day");
    log.mockRestore();
  });

  it("shows today's spend against the budget even when a filter leaves today out", async () => {
    const today = new Date().toISOString().slice(0, 10);
    await writeFile(
      join(home, "usage.jsonl"),
      `{"ts":"2026-06-20T09:00:00.000Z","tool":"t","model":"m","backend":"gemini","costUsd":1}\n`,
    );
    await writeFile(join(home, `spend-${today}.jsonl`), '{"usd":3}\n');
    vi.stubEnv("DAILY_BUDGET_USD", "5");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await cmdStats(values({ until: "2026-06-30" }));
    const out = log.mock.calls.map((c) => c[0]).join("\n");
    expect(out).toContain("$3.00 spent today");
    log.mockRestore();
    vi.unstubAllEnvs();
  });
});

describe("makePrompter", () => {
  it("never shows the typed secret", async () => {
    const input = new PassThrough();
    let shown = "";
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        shown += chunk;
        return true;
      });
    const prompts = makePrompter(true, [], input);
    try {
      const backend = prompts.ask("Backend: ");
      input.write("gemini\r");
      expect(await backend).toBe("gemini");
      const key = prompts.askSecret("Key: ");
      input.write("SECRET\r");
      expect(await key).toBe("SECRET");
    } finally {
      prompts.close();
      write.mockRestore();
    }
    expect(shown).toContain("Key: ");
    expect(shown).not.toContain("SECRET");
  });
});
