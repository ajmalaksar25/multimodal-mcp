import { spawn } from "node:child_process";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const tsx = pathToFileURL(
  join(repo, "node_modules", "tsx", "dist", "loader.mjs"),
).href;

describe("the CLI as a process", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "mmcp-proc-"));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  function run(
    args: string[],
    { input = "", env = {}, root = repo } = {},
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const child = spawn(
      process.execPath,
      ["--import", tsx, join(root, "src", "cli.ts"), ...args],
      {
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: home,
          USERPROFILE: home,
          TEMP: tmpdir(),
          TMPDIR: tmpdir(),
          GEMINI_API_KEY: "",
          GCP_PROJECT_ID: "",
          GOOGLE_GEMINI_BASE_URL: "http://127.0.0.1:1",
          GOOGLE_VERTEX_BASE_URL: "http://127.0.0.1:1",
          GOOGLE_APPLICATION_CREDENTIALS: join(home, "none.json"),
          MULTIMODAL_MCP_HOME: home,
          ...env,
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.stdin.end(input);
    return new Promise((done, reject) => {
      child.on("error", reject);
      child.on("close", (code) => done({ code, stdout, stderr }));
    });
  }

  it("runs when started through a link, as npm's bin is", async () => {
    const link = join(home, "linked");
    symlinkSync(repo, link, "junction");
    const { stdout } = await run(["models"], { root: link });
    expect(stdout).toMatch(/\d+ models/);
  }, 20000);

  it("serve writes nothing but JSON-RPC to stdout", async () => {
    const messages = [
      {
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      },
      { method: "notifications/initialized" },
      {
        id: 2,
        method: "tools/call",
        params: {
          name: "generate_text",
          arguments: { prompt: "hi", backend: "vertex" },
        },
      },
    ];
    const { stdout } = await run(["serve"], {
      input: messages
        .map((m) => `${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`)
        .join(""),
      // Both set: @google/genai announces which one it uses.
      env: { GCP_PROJECT_ID: "p", GOOGLE_API_KEY: "k" },
    });
    const lines = stdout.trim().split("\n");
    expect(lines.map((l) => JSON.parse(l).id)).toEqual([1, 2]);
  }, 20000);

  it("starts when optional variables are present but blank", async () => {
    const { code, stderr } = await run(["models"], {
      env: { MULTIMODAL_GOOGLE_BACKEND: "" },
    });
    expect(stderr).toBe("");
    expect(code).toBe(0);
  }, 20000);

  it("login without an answer saves nothing and says so", async () => {
    const { code, stdout, stderr } = await run(["login"]);
    expect(stdout).not.toContain("Saved");
    expect(stderr).toContain("nothing saved");
    expect(code).toBe(1);
    expect(existsSync(join(home, "credentials.enc"))).toBe(false);
  }, 20000);

  it("login without an answer keeps a store it can't decrypt", async () => {
    const store = join(home, "credentials.enc");
    writeFileSync(store, "sealed with another passphrase");
    const { stdout } = await run(["login"], {
      env: { MULTIMODAL_MCP_PASSPHRASE: "new" },
    });
    expect(stdout).toContain("Could not decrypt");
    expect(readFileSync(store, "utf8")).toBe("sealed with another passphrase");
  }, 20000);

  it("login says when the environment's key is the one being checked", async () => {
    const { stdout } = await run(["login"], {
      input: "gemini\nsaved-key\n",
      env: { GEMINI_API_KEY: "env-key" },
    });
    expect(stdout).toContain("wins over the saved key");
  }, 20000);

  it("login saves the key of the provider it was asked for", async () => {
    const env = { OPENAI_BASE_URL: "http://127.0.0.1:1", OPENAI_API_KEY: "" };
    const login = await run(["login"], { input: "openai\nsaved-key\n", env });
    expect(login.stdout).toContain("Saved encrypted credentials");
    const { stdout } = await run(["doctor"], { env });
    expect(stdout).toMatch(/provider:\s+openai/);
    expect(stdout).toMatch(/openai key:\s+stored/);
    expect(stdout).toMatch(/gemini key:\s+none/);
  }, 30000);

  it("login refuses a provider it doesn't know", async () => {
    const { code, stderr } = await run(["login"], { input: "opnai\nkey\n" });
    expect(stderr).toContain('Unknown provider "opnai"; nothing saved.');
    expect(code).toBe(1);
  }, 20000);

  it("doctor reports usage logging as it really is", async () => {
    const { stdout } = await run(["doctor"], {
      env: { MULTIMODAL_MCP_NO_USAGE_LOG: "0" },
    });
    expect(stdout).toMatch(/usage logging:\s+on/);
  }, 20000);
});
