import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { configDir } from "./credentials.js";
import { dailyBudgetUsd } from "./env.js";
import { loggingDisabled } from "./usage.js";

// Today's spend (UTC), shared by every process that uses this home folder. The
// file holds amounts only, so it is also kept when usage logging is off.
//
// It is append-only and needs no lock: appends land in one order, and reading
// the lines in that order gives every process the same answer to which calls
// fit the budget. A process that dies during a call leaves its hold, which
// counts until the day ends.
interface Entry {
  id?: string;
  hold?: number; // asks to start a call that may cost this much...
  budget?: number; // ...under this budget
  usd?: number; // what a call cost; ends the hold with the same id
}

function todaysFile(): string {
  const day = new Date().toISOString().slice(0, 10);
  return join(configDir(), `spend-${day}.jsonl`);
}

async function append(file: string, entry: Entry): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  // The line break comes first too, so a line cut short by a full disk can't
  // swallow this one.
  await appendFile(file, `\n${JSON.stringify(entry)}\n`, { mode: 0o600 });
  await deleteOlderFiles(file).catch(() => {});
}

const isAmount = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0;

interface Ledger {
  spent: number;
  holds: Map<string, number>; // calls in progress
}

const total = ({ spent, holds }: Ledger): number =>
  [...holds.values()].reduce((sum, usd) => sum + usd, spent);

async function readLedger(file: string): Promise<Ledger> {
  const ledger: Ledger = { spent: 0, holds: new Map() };
  const text = await readFile(file, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  for (const line of text.split("\n")) {
    if (!line) continue;
    let entry: Entry | null;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const { id, hold, budget, usd } = entry ?? {};
    if (id && isAmount(hold) && isAmount(budget)) {
      if (total(ledger) < budget) ledger.holds.set(id, hold);
    } else if (isAmount(usd)) {
      if (id) ledger.holds.delete(id);
      ledger.spent += usd;
    }
  }
  return ledger;
}

async function deleteOlderFiles(current: string): Promise<void> {
  const dir = dirname(current);
  for (const name of await readdir(dir)) {
    if (/^spend-[\d-]{10}\.jsonl$/.test(name) && name < basename(current)) {
      await rm(join(dir, name), { force: true });
    }
  }
}

export interface Reservation {
  // Records what the call cost. Leave it out when that is unknown: the estimate
  // then counts as spent.
  settle(costUsd?: number): Promise<void>;
}

// Sets `estimate` aside for a call before it is made. Refused once today's
// spend, with calls in progress counted at their estimates, reaches
// DAILY_BUDGET_USD. Without a budget nothing is refused.
export async function reserve(
  estimate: number | undefined,
  modelName: string,
): Promise<Reservation | { refused: string }> {
  const file = todaysFile();
  const budget = dailyBudgetUsd();
  if (budget === undefined) {
    return {
      async settle(costUsd) {
        if (!costUsd || loggingDisabled()) return;
        await append(file, { usd: costUsd }).catch(() => {});
      },
    };
  }
  if (estimate === undefined) {
    return {
      refused: `DAILY_BUDGET_USD is set and the price of ${modelName} is unknown, so its cost can't be counted. Use a model that list_models shows with a price.`,
    };
  }

  const id = randomUUID();
  let ledger: Ledger;
  try {
    await append(file, { id, hold: estimate, budget });
    ledger = await readLedger(file);
  } catch (error) {
    return {
      refused: `DAILY_BUDGET_USD is set but today's spend can't be tracked: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!ledger.holds.has(id)) {
    const spent = `~$${ledger.spent.toFixed(4)} spent today (UTC)`;
    return {
      refused:
        ledger.spent >= budget
          ? `Daily budget reached: ${spent} ≥ $${budget} (DAILY_BUDGET_USD). Raise it or wait until tomorrow.`
          : `Daily budget in use: ${spent}, and calls in progress may use the rest of $${budget} (DAILY_BUDGET_USD). Try again when they finish.`,
    };
  }
  return {
    async settle(costUsd = estimate) {
      // If this fails the hold stays, so the call still counts.
      await append(file, { id, usd: costUsd }).catch(() => {});
    },
  };
}

export interface BudgetStatus {
  budget: number;
  spentToday: number;
}

// Null when no DAILY_BUDGET_USD is set.
export async function budgetStatus(): Promise<BudgetStatus | null> {
  const budget = dailyBudgetUsd();
  if (budget === undefined) return null;
  return { budget, spentToday: total(await readLedger(todaysFile())) };
}
