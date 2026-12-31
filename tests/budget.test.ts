import { execFile } from "node:child_process";
import {
  appendFile,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budgetStatus, type Reservation, reserve } from "../src/lib/budget.js";
import { MaybeBilledError } from "../src/providers/billing.js";
import * as gemini from "../src/providers/gemini.js";
import { handleAnalyzeAudio } from "../src/tools/analyzeAudio.js";
import { handleGenerateImage } from "../src/tools/generateImage.js";
import { handleGenerateText } from "../src/tools/generateText.js";
import { handleGenerateVideo } from "../src/tools/generateVideo.js";
import { MP3 } from "./fixtures.js";

const repo = resolve(import.meta.dirname, "..");
let home: string;
const today = () => new Date().toISOString().slice(0, 10);
const ledger = () => join(home, `spend-${today()}.jsonl`);

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "mmcp-budget-"));
  vi.stubEnv("MULTIMODAL_MCP_HOME", home);
  vi.stubEnv("MULTIMODAL_MCP_OUTPUT_DIR", home);
  vi.stubEnv("DAILY_BUDGET_USD", "0.10");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  gemini.setClient("gemini", null);
  await rm(home, { recursive: true, force: true });
});

const accepted = async (estimate: number): Promise<Reservation> => {
  const result = await reserve(estimate, "m");
  if ("refused" in result) throw new Error(result.refused);
  return result;
};
const refusal = async (estimate?: number): Promise<string | undefined> => {
  const result = await reserve(estimate, "m");
  return "refused" in result ? result.refused : undefined;
};

describe("daily budget", () => {
  it("refuses once the spend reaches the budget", async () => {
    await (await accepted(0.01)).settle(0.05);
    expect(await budgetStatus()).toEqual({ budget: 0.1, spentToday: 0.05 });
    await (await accepted(0.01)).settle(0.05);
    expect(await refusal(0.01)).toContain("Daily budget reached: ~$0.1000");
  });

  it("counts calls in progress at their estimate, then at their cost", async () => {
    const first = await accepted(0.2);
    expect(await refusal(0.01)).toContain("calls in progress");
    await first.settle(0.01);
    await accepted(0.01);
  });

  it("lets only one of many simultaneous calls take the last of it", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => reserve(0.1, "m")),
    );
    expect(results.filter((r) => !("refused" in r))).toHaveLength(1);
  });

  it("counts the estimate when the cost stays unknown", async () => {
    await (await accepted(0.1)).settle();
    expect(await refusal(0.01)).toContain("Daily budget reached");
  });

  it("refuses a call whose cost can't be estimated", async () => {
    expect(await refusal(undefined)).toContain("price of m is unknown");
    vi.stubEnv("DAILY_BUDGET_USD", "");
    expect(await refusal(undefined)).toBeUndefined();
  });

  it("refuses when the spend can't be recorded", async () => {
    const file = join(home, "file");
    await writeFile(file, "x");
    vi.stubEnv("MULTIMODAL_MCP_HOME", join(file, "sub"));
    expect(await refusal(0.01)).toContain("can't be tracked");
  });

  it("starts again each day and deletes the old file", async () => {
    const old = join(home, "spend-2020-01-01.jsonl");
    await writeFile(old, '{"usd":99}\n');
    await writeFile(join(home, "usage.jsonl"), "");
    await accepted(0.01);
    expect((await readdir(home)).sort()).toEqual([
      `spend-${today()}.jsonl`,
      "usage.jsonl",
    ]);
  });

  it("skips broken lines, even one that was cut short", async () => {
    await writeFile(ledger(), 'null\n{"usd":-5}\n{"usd":"9"}\n{"usd":0.04');
    await (await accepted(0.01)).settle(0.02);
    await appendFile(ledger(), "junk\n");
    expect((await budgetStatus())?.spentToday).toBeCloseTo(0.02);
  });

  it("counts what processes without a budget spend, unless they log nothing", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "");
    expect(await budgetStatus()).toBeNull();
    await (await accepted(1)).settle(0.03);
    expect(await readdir(home)).toEqual([]);
    vi.stubEnv("MULTIMODAL_MCP_NO_USAGE_LOG", "");
    await (await accepted(1)).settle(0.03);
    vi.stubEnv("DAILY_BUDGET_USD", "0.10");
    expect((await budgetStatus())?.spentToday).toBe(0.03);
  });
});

it("holds across processes that share a home folder", async () => {
  const url = (path: string) => pathToFileURL(resolve(repo, path)).href;
  const start = Date.now() + 3000;
  const script = `
    const { reserve } = await import(${JSON.stringify(url("src/lib/budget.ts"))});
    await new Promise((r) => setTimeout(r, ${start} - Date.now()));
    const taken = await Promise.all([1, 2, 3].map(() => reserve(0.1, "m")));
    console.log(taken.filter((r) => !("refused" in r)).length);`;
  const args = [
    ...["--import", url("node_modules/tsx/dist/loader.mjs")],
    ...["--input-type=module", "-e", script],
  ];
  const run = promisify(execFile);
  const outputs = await Promise.all(
    Array.from({ length: 6 }, () => run(process.execPath, args)),
  );
  const taken = outputs.map(({ stdout }) => Number(stdout));
  expect(taken.reduce((a, b) => a + b)).toBe(1);
}, 30000);

describe("tools under a daily budget", () => {
  const usage = { promptTokens: 0, completionTokens: 24_000 };
  const text = () =>
    vi
      .spyOn(gemini, "generateText")
      .mockResolvedValue({ text: "ok", model: "m", usage });

  it("tracks spend with usage logging off, keeping amounts only", async () => {
    const call = text();
    await handleGenerateText({ prompt: "secret prompt" });
    await handleGenerateText({ prompt: "secret prompt" });
    const third = await handleGenerateText({ prompt: "secret prompt" });
    expect(third.content[0]?.text).toContain("Daily budget reached");
    expect(call).toHaveBeenCalledTimes(2);
    expect(await readdir(home)).toEqual([`spend-${today()}.jsonl`]);
    const saved = await readFile(ledger(), "utf8");
    expect(saved).not.toMatch(/secret|gemini/);
  });

  it("runs small calls side by side", async () => {
    const call = text().mockResolvedValue({ text: "ok", model: "m" });
    await Promise.all(
      Array.from({ length: 5 }, () =>
        handleGenerateText({ prompt: "x", max_output_tokens: 1000 }),
      ),
    );
    expect(call).toHaveBeenCalledTimes(5);
  });

  it("refuses a model without a price before calling it", async () => {
    const call = vi.spyOn(gemini, "generateImage");
    const result = await handleGenerateImage({
      prompt: "x",
      model: "nano-banana-pro-preview",
      confirm_paid: true,
    });
    expect(result.content[0]?.text).toContain("price of gemini:nano-banana");
    expect(call).not.toHaveBeenCalled();
  });

  it("holds little for a small recording", async () => {
    const path = join(home, "a.mp3");
    await writeFile(path, MP3);
    const usage = { promptTokens: 50, completionTokens: 5 };
    const call = vi
      .spyOn(gemini, "analyzeMedia")
      .mockResolvedValue({ text: "ok", model: "m", usage });
    const ask = () =>
      handleAnalyzeAudio({ audio: path, max_output_tokens: 1000 });
    await Promise.all([ask(), ask(), ask()]);
    expect(call).toHaveBeenCalledTimes(3);
  });

  it("gives the reservation back when a call fails", async () => {
    vi.spyOn(gemini, "generateText").mockRejectedValue(new Error("no"));
    for (let i = 0; i < 3; i++) await handleGenerateText({ prompt: "x" });
    expect((await budgetStatus())?.spentToday).toBe(0);
  });

  it("keeps it when a failed video may still be billed", async () => {
    const call = vi.spyOn(gemini, "generateVideo");
    const ask = () =>
      handleGenerateVideo({ prompt: "x", confirm_paid: true, duration_sec: 4 });
    const usage = { promptTokens: 0, videoTokens: 0, videoSeconds: 0 };
    call.mockResolvedValueOnce({ model: "m", files: [], usage });
    await ask();
    expect((await budgetStatus())?.spentToday).toBe(0);
    call.mockRejectedValueOnce(new MaybeBilledError("timed out"));
    await ask();
    expect((await budgetStatus())?.spentToday).toBeGreaterThan(0.1);
    expect((await ask()).content[0]?.text).toContain("Daily budget reached");
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("counts an image that could not be saved", async () => {
    const output_dir = join(home, "gone");
    const inlineData = { data: "aa", mimeType: "image/png" };
    const generateContent = vi.fn(async () => {
      await rm(output_dir, { recursive: true });
      return { candidates: [{ content: { parts: [{ inlineData }] } }] };
    });
    gemini.setClient("gemini", { models: { generateContent } } as never);
    const ask = () => handleGenerateImage({ prompt: "x", output_dir });
    for (let i = 0; i < 20; i++) await ask();
    expect((await budgetStatus())?.spentToday).toBeGreaterThan(0.09);
    expect((await ask()).content[0]?.text).toContain("Daily budget reached");
    expect(generateContent.mock.calls.length).toBeLessThan(5);
  });

  it("refuses to run with a budget that isn't an amount", async () => {
    const call = text();
    for (const budget of ["-1", "$5", "5,00", "5 USD"]) {
      vi.stubEnv("DAILY_BUDGET_USD", budget);
      const result = await handleGenerateText({ prompt: "x" });
      expect(result.content[0]?.text).toContain("must be a number of dollars");
    }
    vi.stubEnv("DAILY_BUDGET_USD", "0");
    const result = await handleGenerateText({ prompt: "x" });
    expect(result.content[0]?.text).toContain("Daily budget reached");
    expect(call).not.toHaveBeenCalled();
  });

  it("lets free models run whatever the budget", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "0");
    vi.stubEnv("OPENROUTER_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            '{"choices":[{"message":{"content":"hi"}}],"usage":{"prompt_tokens":3,"completion_tokens":1}}',
          ),
      ),
    );
    const result = await handleGenerateText({
      prompt: "x",
      model: "openrouter:google/gemma-4-31b-it:free",
    });
    expect(result.content[0]?.text).toBe("hi");
    expect(result.content[1]?.text).toContain("cost_usd: 0 (");
  });

  it("can estimate every model that has a price", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "1000");
    vi.stubEnv("OPENAI_API_KEY", "k");
    const image = vi.spyOn(gemini, "generateImage");
    image.mockResolvedValue({ model: "m", files: [] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"data":[]}')),
    );
    for (const model of [
      "gemini:gemini-3-pro-image",
      "gemini:gemini-2.5-flash-image",
      "openai:gpt-image-2.6-flare",
    ]) {
      const result = await handleGenerateImage({
        prompt: "x",
        model,
        confirm_paid: true,
      });
      expect(result.content[0]?.text).toContain("no image data");
    }
  });
});
