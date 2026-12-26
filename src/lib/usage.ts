import { createReadStream, existsSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { configDir } from "./credentials.js";
import { dailyBudgetUsd } from "./env.js";

// One line of usage.jsonl: a single tool call that hit a model.
export interface UsageRecord {
  ts: string; // ISO 8601
  tool: string;
  model: string;
  // Serving provider id ("gemini" | "vertex" | "openrouter" | …).
  backend: string;
  promptTokens?: number;
  completionTokens?: number;
  imageCount?: number;
  videoSeconds?: number;
  videoCount?: number;
  costUsd?: number; // estimated at paid-tier rates; absent when price is unknown
}

export function usageLogPath(): string {
  return resolve(configDir(), "usage.jsonl");
}

export function loggingDisabled(): boolean {
  const v = process.env.MULTIMODAL_MCP_NO_USAGE_LOG;
  return v === "1" || v === "true";
}

// Append one record. Best-effort: analytics must never break a real call, so any
// failure (and the MULTIMODAL_MCP_NO_USAGE_LOG opt-out) is swallowed silently.
export async function logUsage(rec: UsageRecord): Promise<void> {
  if (loggingDisabled()) return;
  try {
    await mkdir(configDir(), { recursive: true, mode: 0o700 });
    await appendFile(usageLogPath(), `${JSON.stringify(rec)}\n`, "utf8");
  } catch {
    // ignore — never surface a logging error to the caller
  }
}

export interface UsageFilter {
  since?: string; // include records with ts >= since (ISO date or datetime)
  until?: string; // include records with ts <= until
}

// Read the log line-by-line (bounded memory), skipping blank/malformed lines.
// Normalize a since/until bound so it compares correctly against stored ts
// (always a UTC `...Z` datetime). A date-only bound stays a bare date for
// `since` (sorts before same-day times → inclusive from midnight) and widens to
// end-of-day for `until`; a datetime bound is canonicalized to UTC ISO so a
// missing/odd offset doesn't make the string compare lexically wrong.
function normalizeBound(
  value: string | undefined,
  endOfDay: boolean,
): string | undefined {
  if (!value) return undefined;
  if (!value.includes("T")) {
    return endOfDay ? `${value}T23:59:59.999Z` : value;
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toISOString();
}

export async function readUsage(
  filter: UsageFilter = {},
): Promise<UsageRecord[]> {
  const path = usageLogPath();
  if (!existsSync(path)) return [];
  const since = normalizeBound(filter.since, false);
  const until = normalizeBound(filter.until, true);
  const records: UsageRecord[] = [];
  const rl = createInterface({
    input: createReadStream(path, "utf8"),
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let rec: UsageRecord;
    try {
      rec = JSON.parse(trimmed) as UsageRecord;
    } catch {
      continue;
    }
    if (!rec || typeof rec.ts !== "string") continue;
    if (since && rec.ts < since) continue;
    if (until && rec.ts > until) continue;
    records.push(rec);
  }
  return records;
}

export interface GroupStat {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
}

// A type alias (not interface) so it gains an implicit index signature and is
// assignable to the MCP SDK's structuredContent ({ [x: string]: unknown }).
export type UsageSummary = {
  totalCalls: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCostUsd: number;
  callsWithoutCost: number; // calls whose cost couldn't be estimated
  since?: string;
  until?: string;
  byModel: Record<string, GroupStat>;
  byTool: Record<string, GroupStat>;
  byBackend: Record<string, GroupStat>;
  byDay: Record<string, GroupStat>; // keyed by UTC date (YYYY-MM-DD)
};

function bump(
  group: Record<string, GroupStat>,
  key: string,
  rec: UsageRecord,
): void {
  let g = group[key];
  if (!g) {
    g = { calls: 0, promptTokens: 0, completionTokens: 0, costUsd: 0 };
    group[key] = g;
  }
  g.calls++;
  g.promptTokens += rec.promptTokens ?? 0;
  g.completionTokens += rec.completionTokens ?? 0;
  g.costUsd += rec.costUsd ?? 0;
}

export function aggregate(records: UsageRecord[]): UsageSummary {
  const summary: UsageSummary = {
    totalCalls: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalCostUsd: 0,
    callsWithoutCost: 0,
    byModel: {},
    byTool: {},
    byBackend: {},
    byDay: {},
  };
  for (const rec of records) {
    summary.totalCalls++;
    summary.totalPromptTokens += rec.promptTokens ?? 0;
    summary.totalCompletionTokens += rec.completionTokens ?? 0;
    summary.totalCostUsd += rec.costUsd ?? 0;
    if (rec.costUsd == null) summary.callsWithoutCost++;
    if (!summary.since || rec.ts < summary.since) summary.since = rec.ts;
    if (!summary.until || rec.ts > summary.until) summary.until = rec.ts;
    bump(summary.byModel, rec.model ?? "(unknown)", rec);
    bump(summary.byTool, rec.tool ?? "(unknown)", rec);
    bump(summary.byBackend, rec.backend ?? "(unknown)", rec);
    bump(summary.byDay, rec.ts.slice(0, 10), rec);
  }
  return summary;
}

export interface BudgetStatus {
  exceeded: boolean;
  spentToday: number;
  budget: number;
}

// Returns null when no DAILY_BUDGET_USD is configured (zero overhead — no log
// read). Otherwise sums today's (UTC) estimated spend from the log. Fail-open:
// a read error returns null so an analytics glitch never blocks a real call.
export async function checkDailyBudget(): Promise<BudgetStatus | null> {
  const budget = dailyBudgetUsd();
  if (budget === undefined) return null;
  try {
    const today = new Date().toISOString().slice(0, 10);
    const records = await readUsage({ since: today });
    const spentToday = records.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
    return { exceeded: spentToday >= budget, spentToday, budget };
  } catch {
    return null;
  }
}
