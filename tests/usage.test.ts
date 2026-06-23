import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  aggregate,
  checkDailyBudget,
  logUsage,
  readUsage,
  type UsageRecord,
  usageLogPath,
} from "../src/lib/usage.js";
import { handleGetUsageStats } from "../src/tools/getUsageStats.js";

const rec = (over: Partial<UsageRecord> = {}): UsageRecord => ({
  ts: "2026-06-20T10:00:00.000Z",
  tool: "generate_image",
  model: "gemini-2.5-flash-image",
  backend: "gemini",
  promptTokens: 100,
  imageCount: 1,
  costUsd: 0.039,
  ...over,
});

describe("usage log", () => {
  let home: string;
  let prevDisabled: string | undefined;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "mmcp-usage-"));
    process.env.MULTIMODAL_MCP_HOME = home;
    prevDisabled = process.env.MULTIMODAL_MCP_NO_USAGE_LOG;
    delete process.env.MULTIMODAL_MCP_NO_USAGE_LOG;
  });

  afterEach(async () => {
    delete process.env.MULTIMODAL_MCP_HOME;
    delete process.env.DAILY_BUDGET_USD;
    if (prevDisabled === undefined) {
      delete process.env.MULTIMODAL_MCP_NO_USAGE_LOG;
    } else {
      process.env.MULTIMODAL_MCP_NO_USAGE_LOG = prevDisabled;
    }
    await rm(home, { recursive: true, force: true });
  });

  it("returns [] when no log exists", async () => {
    expect(await readUsage()).toEqual([]);
  });

  it("appends and reads back records in order", async () => {
    await logUsage(rec());
    await logUsage(rec({ tool: "analyze_image", model: "gemini-2.5-flash" }));
    const records = await readUsage();
    expect(records).toHaveLength(2);
    expect(records[0]?.tool).toBe("generate_image");
    expect(records[1]?.tool).toBe("analyze_image");
  });

  it("respects the MULTIMODAL_MCP_NO_USAGE_LOG opt-out", async () => {
    process.env.MULTIMODAL_MCP_NO_USAGE_LOG = "1";
    await logUsage(rec());
    expect(await readUsage()).toEqual([]);
  });

  it("never throws on a write failure", async () => {
    const filePath = join(home, "afile");
    await writeFile(filePath, "x");
    // An ancestor of the target is a file, so mkdir/append must fail (ENOTDIR).
    process.env.MULTIMODAL_MCP_HOME = join(filePath, "cant", "write");
    await expect(logUsage(rec())).resolves.toBeUndefined();
  });

  it("skips malformed lines and filters by since/until", async () => {
    await logUsage(rec({ ts: "2026-06-01T00:00:00.000Z" }));
    await logUsage(rec({ ts: "2026-06-15T00:00:00.000Z" }));
    await logUsage(rec({ ts: "2026-06-30T00:00:00.000Z" }));
    await appendFile(usageLogPath(), "not json\n\n", "utf8");

    const all = await readUsage();
    expect(all).toHaveLength(3); // junk + blank lines skipped

    const mid = await readUsage({ since: "2026-06-10", until: "2026-06-20" });
    expect(mid).toHaveLength(1);
    expect(mid[0]?.ts).toBe("2026-06-15T00:00:00.000Z");
  });

  it("treats a date-only until as inclusive end-of-day", async () => {
    await logUsage(rec({ ts: "2026-06-15T08:30:00.000Z" }));
    await logUsage(rec({ ts: "2026-06-15T23:59:00.000Z" }));
    await logUsage(rec({ ts: "2026-06-16T00:01:00.000Z" }));
    const upTo15 = await readUsage({ until: "2026-06-15" });
    expect(upTo15).toHaveLength(2); // both of the 15th, not the 16th
  });

  it("normalizes a datetime bound to UTC for comparison", async () => {
    await logUsage(rec({ ts: "2026-06-15T09:00:00.000Z" }));
    await logUsage(rec({ ts: "2026-06-15T11:00:00.000Z" }));
    // A bound with an explicit Z must compare chronologically, not by length.
    const after10 = await readUsage({ since: "2026-06-15T10:00:00Z" });
    expect(after10).toHaveLength(1);
    expect(after10[0]?.ts).toBe("2026-06-15T11:00:00.000Z");
  });

  it("get_usage_stats aggregates the logged records", async () => {
    await logUsage(rec({ costUsd: 0.039 }));
    await logUsage(rec({ costUsd: 0.039 }));
    await logUsage(
      rec({
        tool: "analyze_image",
        model: "gemini-2.5-flash",
        imageCount: undefined,
        completionTokens: 50,
        costUsd: undefined,
      }),
    );

    const result = await handleGetUsageStats({});
    const sc = result.structuredContent as {
      totalCalls: number;
      totalCostUsd: number;
      callsWithoutCost: number;
      byModel: Record<string, { calls: number }>;
      byTool: Record<string, { calls: number }>;
    };
    expect(sc.totalCalls).toBe(3);
    expect(sc.callsWithoutCost).toBe(1);
    expect(sc.byModel["gemini-2.5-flash-image"]?.calls).toBe(2);
    expect(sc.byTool.analyze_image?.calls).toBe(1);
    expect(sc.totalCostUsd).toBeCloseTo(0.078, 6);
  });

  it("checkDailyBudget: null when unset, tracks/exceeds today's spend", async () => {
    expect(await checkDailyBudget()).toBeNull();

    const today = new Date().toISOString().slice(0, 10);
    await logUsage(rec({ ts: `${today}T10:00:00.000Z`, costUsd: 0.05 }));
    // A record from a prior day must not count toward today's budget.
    await logUsage(rec({ ts: "2020-01-01T10:00:00.000Z", costUsd: 99 }));

    process.env.DAILY_BUDGET_USD = "0.10";
    let status = await checkDailyBudget();
    expect(status?.exceeded).toBe(false);
    expect(status?.spentToday).toBeCloseTo(0.05, 6);

    await logUsage(rec({ ts: `${today}T11:00:00.000Z`, costUsd: 0.06 }));
    status = await checkDailyBudget();
    expect(status?.exceeded).toBe(true); // 0.11 >= 0.10
  });
});

describe("aggregate", () => {
  it("sums totals and groups by model/tool/backend", () => {
    const summary = aggregate([
      rec({ promptTokens: 10, costUsd: 0.039 }),
      rec({ promptTokens: 10, costUsd: 0.039 }),
      rec({
        tool: "analyze_image",
        model: "gemini-2.5-flash",
        backend: "vertex",
        promptTokens: 5,
        completionTokens: 20,
        imageCount: undefined,
        costUsd: undefined,
      }),
    ]);
    expect(summary.totalCalls).toBe(3);
    expect(summary.callsWithoutCost).toBe(1);
    expect(summary.totalPromptTokens).toBe(25);
    expect(summary.totalCompletionTokens).toBe(20);
    expect(summary.totalCostUsd).toBeCloseTo(0.078, 6);
    expect(summary.byModel["gemini-2.5-flash-image"]?.calls).toBe(2);
    expect(summary.byTool.analyze_image?.calls).toBe(1);
    expect(summary.byBackend.vertex?.calls).toBe(1);
    expect(summary.byBackend.gemini?.calls).toBe(2);
    expect(summary.since).toBe("2026-06-20T10:00:00.000Z");
    expect(summary.until).toBe("2026-06-20T10:00:00.000Z");
  });

  it("handles an empty record set", () => {
    const summary = aggregate([]);
    expect(summary.totalCalls).toBe(0);
    expect(summary.since).toBeUndefined();
    expect(summary.byModel).toEqual({});
    expect(summary.byDay).toEqual({});
  });

  it("buckets by UTC day", () => {
    const summary = aggregate([
      rec({ ts: "2026-06-20T10:00:00.000Z" }),
      rec({ ts: "2026-06-20T18:00:00.000Z" }),
      rec({ ts: "2026-06-21T09:00:00.000Z" }),
    ]);
    expect(summary.byDay["2026-06-20"]?.calls).toBe(2);
    expect(summary.byDay["2026-06-21"]?.calls).toBe(1);
  });

  it("buckets records missing a dimension under (unknown)", () => {
    const partial = { ts: "2026-06-20T10:00:00.000Z" } as UsageRecord;
    const summary = aggregate([partial]);
    expect(summary.totalCalls).toBe(1);
    expect(summary.byModel["(unknown)"]?.calls).toBe(1);
    expect(summary.byTool["(unknown)"]?.calls).toBe(1);
    expect(summary.byBackend["(unknown)"]?.calls).toBe(1);
  });
});
