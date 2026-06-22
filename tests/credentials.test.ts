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

    expect(loadStoredCredentials()).toEqual({ GEMINI_API_KEY: "secret-key-123" });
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
});
