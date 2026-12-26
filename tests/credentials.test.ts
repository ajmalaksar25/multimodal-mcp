import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearCredentials,
  credentialsPath,
  loadStoredCredentials,
  saveCredentials,
} from "../src/lib/credentials.js";

describe("credentials store", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "mmcp-cred-"));
    process.env.MULTIMODAL_MCP_HOME = home;
  });

  afterEach(async () => {
    delete process.env.MULTIMODAL_MCP_HOME;
    delete process.env.MULTIMODAL_MCP_PASSPHRASE;
    await rm(home, { recursive: true, force: true });
  });

  it("returns {} when no store exists", () => {
    expect(loadStoredCredentials()).toEqual({});
  });

  it("round-trips with a passphrase and never writes plaintext", async () => {
    process.env.MULTIMODAL_MCP_PASSPHRASE = "correct horse";
    saveCredentials({ GEMINI_API_KEY: "secret-key-123" });

    expect(loadStoredCredentials()).toEqual({
      GEMINI_API_KEY: "secret-key-123",
    });
    const onDisk = await readFile(credentialsPath());
    expect(onDisk.toString("utf8")).not.toContain("secret-key-123");
  });

  it("round-trips with a local key file when no passphrase is set", () => {
    saveCredentials({ GCP_PROJECT_ID: "my-proj", GCP_LOCATION: "us-central1" });
    expect(loadStoredCredentials()).toEqual({
      GCP_PROJECT_ID: "my-proj",
      GCP_LOCATION: "us-central1",
    });
  });

  it("throws on a wrong passphrase", () => {
    process.env.MULTIMODAL_MCP_PASSPHRASE = "right";
    saveCredentials({ GEMINI_API_KEY: "abc" });
    process.env.MULTIMODAL_MCP_PASSPHRASE = "wrong";
    expect(() => loadStoredCredentials()).toThrow(/decrypt/i);
  });

  it("clears the store", () => {
    saveCredentials({ GEMINI_API_KEY: "abc" });
    clearCredentials();
    expect(loadStoredCredentials()).toEqual({});
  });

  it("writes a version byte for new stores", async () => {
    process.env.MULTIMODAL_MCP_PASSPHRASE = "pw";
    saveCredentials({ GEMINI_API_KEY: "x" });
    const onDisk = await readFile(credentialsPath());
    expect(onDisk[0]).toBe(2); // FORMAT_VERSION
  });

  it("still reads a legacy v1 store (no version byte, old scrypt cost)", () => {
    process.env.MULTIMODAL_MCP_PASSPHRASE = "legacy-pass";
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = scryptSync("legacy-pass", salt, 32); // default N=16384, no options
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([
      cipher.update(JSON.stringify({ GEMINI_API_KEY: "old-key" }), "utf8"),
      cipher.final(),
    ]);
    // Legacy layout: salt|iv|tag|data with NO leading version byte.
    writeFileSync(
      credentialsPath(),
      Buffer.concat([salt, iv, cipher.getAuthTag(), data]),
    );
    expect(loadStoredCredentials()).toEqual({ GEMINI_API_KEY: "old-key" });
  });

  it("saves again after the local key file was damaged", () => {
    saveCredentials({ GEMINI_API_KEY: "abc" });
    writeFileSync(join(home, "key"), "");
    expect(() => loadStoredCredentials()).toThrow(/login/);
    saveCredentials({ GEMINI_API_KEY: "abc" });
    expect(loadStoredCredentials()).toEqual({ GEMINI_API_KEY: "abc" });
  });

  it.skipIf(process.platform === "win32")(
    "narrows the mode of an existing store",
    () => {
      writeFileSync(credentialsPath(), "", { mode: 0o644 });
      saveCredentials({ GEMINI_API_KEY: "abc" });
      expect(statSync(credentialsPath()).mode & 0o777).toBe(0o600);
      expect(statSync(join(home, "key")).mode & 0o777).toBe(0o600);
    },
  );

  it("leaves no temporary files behind", () => {
    saveCredentials({ GEMINI_API_KEY: "abc" });
    expect(readdirSync(home).sort()).toEqual(["credentials.enc", "key"]);
  });
});
