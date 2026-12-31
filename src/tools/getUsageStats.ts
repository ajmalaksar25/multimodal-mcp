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
    "What these tools were used for on this computer: calls, tokens and estimated cost by model, tool, provider and day.",
  inputSchema: {
    since: z.string().optional().describe("ISO date, e.g. 2026-06-01."),
    until: z.string().optional().describe("ISO date."),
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
