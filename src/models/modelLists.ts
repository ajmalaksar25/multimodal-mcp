import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { configDir } from "../lib/credentials.js";
import type { ListedModel } from "../providers/types.js";

export interface ModelList {
  account: string;
  at: number;
  models: ListedModel[];
}

const pathFor = (providerId: string): string =>
  join(configDir(), "models", `${encodeURIComponent(providerId)}.json`);

export function readModelList(providerId: string): ModelList | undefined {
  try {
    const list = JSON.parse(readFileSync(pathFor(providerId), "utf8"));
    const ok =
      typeof list?.account === "string" &&
      typeof list.at === "number" &&
      Array.isArray(list.models) &&
      list.models.length > 0 &&
      list.models.every((m: ListedModel | null) => typeof m?.id === "string");
    return ok ? list : undefined;
  } catch {
    return undefined;
  }
}

export function writeModelList(providerId: string, list: ModelList): void {
  const path = pathFor(providerId);
  const tmp = `${path}.${randomUUID()}`;
  try {
    mkdirSync(join(configDir(), "models"), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(list), { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    rmSync(tmp, { force: true });
  }
}
