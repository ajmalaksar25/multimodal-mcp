import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ProgressNotification } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as gemini from "../src/providers/gemini.js";
import { createServer } from "../src/server.js";

const readJson = (name: string) =>
  JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));

async function connect(): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer().connect(a);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(b);
  return client;
}

describe("the server", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps a slow call alive with progress, and stops after it", async () => {
    let finish = () => {};
    vi.spyOn(gemini, "generateText").mockReturnValue(
      new Promise((done) => {
        finish = () => done({ text: "hi", model: "m" });
      }),
    );
    const client = await connect();
    vi.useFakeTimers();
    const seen: ProgressNotification["params"][] = [];
    const call = client.callTool(
      { name: "generate_text", arguments: { prompt: "hi" } },
      undefined,
      {
        onprogress: (p) => seen.push(p as ProgressNotification["params"]),
        resetTimeoutOnProgress: true,
        timeout: 15_000,
      },
    );
    await vi.advanceTimersByTimeAsync(35_000);
    expect(seen.map((p) => p.progress)).toEqual([10, 20, 30]);
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect((await call).isError).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still takes the old name of provider", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "generate_text",
      arguments: { prompt: "hi", backend: "vertex" },
    });
    expect(JSON.stringify(result.content)).toContain("vertex");
  });

  it("is described for the MCP registry as the package it is", () => {
    const pkg = readJson("package.json");
    const listing = readJson("server.json");
    expect(listing.name).toBe(pkg.mcpName);
    expect(listing.version).toBe(pkg.version);
    expect(listing.packages).toMatchObject([
      { identifier: pkg.name, version: pkg.version },
    ]);
    expect(listing.description.length).toBeLessThanOrEqual(100);
  });
});
