import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { configDir } from "./credentials.js";
import { dailyBudgetUsd } from "./env.js";
import { errorMessage } from "./errors.js";
import { loggingDisabled } from "./usage.js";

interface Entry {
  id?: string;
  hold?: number;
  budget?: number;
  usd?: number;
}

function todaysFile(): string {
  const day = new Date().toISOString().slice(0, 10);
  return join(configDir(), `spend-${day}.jsonl`);
}

const onItsOwnLine = (entry: Entry): string => `\n${JSON.stringify(entry)}\n`;

async function append(file: string, entry: Entry): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await appendFile(file, onItsOwnLine(entry), { mode: 0o600 });
  await deleteOlderFiles(file).catch(() => {});
}

const isAmount = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0;

interface Ledger {
  spent: number;
  holds: Map<string, number>;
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
      const earlierCallsLeaveRoom = total(ledger) < budget;
      if (earlierCallsLeaveRoom) ledger.holds.set(id, hold);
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
  settle(costUsd?: number): Promise<void>;
}

export async function reserve(
  estimate: number | undefined,
  modelName: string,
): Promise<Reservation | { refused: string }> {
  const file = todaysFile();
  const budget = dailyBudgetUsd();
  if (budget === undefined || estimate === 0) {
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
      refused: `DAILY_BUDGET_USD is set but today's spend can't be tracked: ${errorMessage(error)}`,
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
      await append(file, { id, usd: costUsd }).catch(() => {});
    },
  };
}

export async function budgetStatus() {
  const budget = dailyBudgetUsd();
  if (budget === undefined) return null;
  return { budget, spentToday: total(await readLedger(todaysFile())) };
}
