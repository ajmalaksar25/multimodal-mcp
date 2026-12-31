import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  loadStoredCredentials,
  saveCredentials,
} from "../src/lib/credentials.js";

let home: string;
const otherKey = Buffer.alloc(32, 7);

function anotherLoginWritesItsKey(): void {
  writeFileSync(join(home, "key"), otherKey);
}

vi.mock("node:crypto", async (original) => {
  const crypto = await original<typeof import("node:crypto")>();
  return {
    ...crypto,
    randomBytes: (size: number) => {
      const isMakingKey = size === 32;
      if (isMakingKey) anotherLoginWritesItsKey();
      return crypto.randomBytes(size);
    },
  };
});

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "mmcp-race-"));
  process.env.MULTIMODAL_MCP_HOME = home;
});

afterEach(async () => {
  delete process.env.MULTIMODAL_MCP_HOME;
  await rm(home, { recursive: true, force: true });
});

it("two logins at once share one key instead of overwriting each other's", () => {
  saveCredentials({ GEMINI_API_KEY: "abc" });
  expect(readFileSync(join(home, "key"))).toEqual(otherKey);
  expect(loadStoredCredentials()).toEqual({ GEMINI_API_KEY: "abc" });
});
