import { z } from "zod";
import { errorMessage } from "../lib/errors.js";
import { aggregate, readUsage } from "../lib/usage.js";
import { errorResult } from "./shared.js";

const groupStat = z.object({
  calls: z.number(),
  promptTokens: z.number(),
  completionTokens: z.number(),
  costUsd: z.number(),
});

export const getUsageStatsConfig = {
  title: "Get Usage Stats",
  description:
    "Summarize this machine's locally-logged multimodal-mcp usage: call counts, token totals, and estimated cost (at paid-tier rates), grouped by model, tool, and backend. Reads ~/.multimodal-mcp/usage.jsonl. Costs are approximate and omitted for models with no known price.",
  inputSchema: {
    since: z
      .string()
      .optional()
      .describe(
        "Only include calls at or after this ISO date/datetime (e.g. 2026-06-01).",
      ),
    until: z
      .string()
      .optional()
      .describe("Only include calls at or before this ISO date/datetime."),
  },
  outputSchema: {
    totalCalls: z.number(),
    totalPromptTokens: z.number(),
    totalCompletionTokens: z.number(),
    totalCostUsd: z.number(),
    callsWithoutCost: z.number(),
    since: z.string().optional(),
    until: z.string().optional(),
    byModel: z.record(z.string(), groupStat),
    byTool: z.record(z.string(), groupStat),
    byBackend: z.record(z.string(), groupStat),
    byDay: z.record(z.string(), groupStat),
  },
  annotations: {
    title: "Get Usage Stats",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

export interface GetUsageStatsArgs {
  since?: string;
  until?: string;
}

export async function handleGetUsageStats(args: GetUsageStatsArgs) {
  try {
    const summary = aggregate(
      await readUsage({ since: args.since, until: args.until }),
    );
    return {
      content: [
        { type: "text" as const, text: JSON.stringify(summary, null, 2) },
      ],
      structuredContent: summary,
    };
  } catch (error) {
    return errorResult(`get_usage_stats failed: ${errorMessage(error)}`);
  }
}
