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

// The model list each provider last returned, one small file per provider under
// the config dir. Every agent session runs its own copy of this server; with the
// file, only one of them asks the provider, about once a day. What is stored is
// the provider's own answer: prices and capabilities are added when it is read.

export interface ModelList {
  account: string; // fingerprint of the credentials the list was read with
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
    return undefined; // absent or damaged: the provider is asked again
  }
}

// Written whole and renamed, so another session never reads half a file. Failing
// to save only costs the next session a request.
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
