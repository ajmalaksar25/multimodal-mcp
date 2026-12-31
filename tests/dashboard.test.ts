import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startDashboard } from "../src/lib/dashboard.js";

describe("dashboard server", () => {
  let home: string;
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "mmcp-dash-"));
    process.env.MULTIMODAL_MCP_HOME = home;
    log = vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    delete process.env.MULTIMODAL_MCP_HOME;
    log.mockRestore();
    await rm(home, { recursive: true, force: true });
  });

  it("serves aggregated stats JSON and the HTML page", async () => {
    await writeFile(
      join(home, "usage.jsonl"),
      '{"ts":"2026-06-20T09:00:00.000Z","tool":"generate_image","model":"gemini-2.5-flash-image","backend":"gemini","promptTokens":50,"imageCount":1,"costUsd":0.039}\n',
      "utf8",
    );
    const server = await startDashboard({ port: 0 });
    try {
      const { port } = server.address() as AddressInfo;
      const stats = await fetch(`http://127.0.0.1:${port}/api/stats`).then(
        (r) => r.json(),
      );
      expect(stats.totalCalls).toBe(1);
      expect(stats.byModel["gemini-2.5-flash-image"].calls).toBe(1);
      expect(stats.byDay["2026-06-20"].calls).toBe(1);
      expect(stats.budget).toBeNull();

      const html = await fetch(`http://127.0.0.1:${port}/`).then((r) =>
        r.text(),
      );
      expect(html).toContain("<!doctype html>");
      expect(html).toContain("multimodal-mcp");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("answers only to its own names, so another site's page can't read it", async () => {
    const server = await startDashboard({ port: 0 });
    const { port } = server.address() as AddressInfo;
    const statusFor = (host: string, path: string) =>
      new Promise((resolve) => {
        get({ port, host: "127.0.0.1", path, headers: { host } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
      });
    try {
      for (const path of ["/", "/api/stats"]) {
        expect(await statusFor(`127.0.0.1:${port}`, path)).toBe(200);
        expect(await statusFor(`localhost:${port}`, path)).toBe(200);
        expect(await statusFor("LOCALHOST", path)).toBe(200);
        expect(await statusFor("example.com", path)).toBe(403);
        expect(await statusFor(`localhost.example.com:${port}`, path)).toBe(
          403,
        );
        expect(await statusFor("127.0.0.1.example.com", path)).toBe(403);
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("rejects when the port is taken instead of crashing", async () => {
    const first = await startDashboard({ port: 0 });
    try {
      const { port } = first.address() as AddressInfo;
      await expect(startDashboard({ port })).rejects.toThrow(/EADDRINUSE/);
    } finally {
      await new Promise((resolve) => first.close(resolve));
    }
  }, 3000);
});
