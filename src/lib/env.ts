import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import {
  type Credentials,
  credentialsPath,
  loadStoredCredentials,
} from "./credentials.js";

// Load .env files from the package root regardless of cwd, so the MCP
// server picks up credentials whether launched via `pnpm dev`, the built
// `dist/server.js`, or by Claude Code from an arbitrary directory.
const moduleDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(moduleDir, "..", "..");
for (const name of [".env.local", ".env"]) {
  const candidate = resolve(packageRoot, name);
  if (existsSync(candidate)) {
    loadDotenv({ path: candidate });
  }
}

const envSchema = z.object({
  GEMINI_API_KEY: z.string().optional(),
  GCP_PROJECT_ID: z.string().optional(),
  GCP_LOCATION: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_BASE_URL: z.string().optional(),
  MULTIMODAL_GOOGLE_BACKEND: z.enum(["gemini", "vertex"]).optional(),
  DAILY_BUDGET_USD: z.string().optional(),
});

// A blank variable (an unfilled line copied from .env.example, or "" in an MCP
// config) means "not set"; it must not hide the stored credentials.
const parsed = envSchema.safeParse(
  Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== "")),
);
if (!parsed.success) {
  throw new Error(`Invalid environment: ${parsed.error.message}`);
}

export const env = parsed.data;

// Read live from process.env (not the cached parse) so it can be set per-call
// or in tests. Throws on a value that isn't an amount, which must not pass for
// "no limit".
export function dailyBudgetUsd(): number | undefined {
  const raw = process.env.DAILY_BUDGET_USD;
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(
      `DAILY_BUDGET_USD must be a number of dollars such as 5, not "${raw}".`,
    );
  }
  return n;
}

// Deterministic/air-gapped mode: connectors skip live model discovery and use
// their bundled catalog. Read live from process.env so it can be toggled per
// process or in tests.
export function isOffline(): boolean {
  const v = process.env.MULTIMODAL_MCP_OFFLINE;
  return v === "1" || v === "true";
}

// The encrypted store is consulted only when an env var is absent, so env always
// wins. It is read again when the file changes: a running server must see a
// later `login`, but decrypting with a passphrase is slow and routing asks often.
let _stored: { version: string; creds: Credentials } | null = null;
function stored(): Credentials {
  const path = credentialsPath();
  const file = statSync(path, { throwIfNoEntry: false });
  const version = `${path}|${file?.mtimeMs}|${file?.size}|${file?.ino}`;
  if (_stored?.version !== version) {
    _stored = { version, creds: loadStoredCredentials() };
  }
  return _stored.creds;
}

// A provider is a routing candidate only when its credentials are configured.
// Read process.env live (so tests/sessions that set keys after import are
// honored) and fall back to the encrypted store; a blank variable is "not set".
function configured(key: keyof Credentials): boolean {
  try {
    return Boolean(process.env[key] || stored()[key]);
  } catch {
    return false;
  }
}

export const geminiConfigured = (): boolean => configured("GEMINI_API_KEY");
export const vertexConfigured = (): boolean => configured("GCP_PROJECT_ID");
export const openaiConfigured = (): boolean => configured("OPENAI_API_KEY");

// Keys are printable ASCII. Drop line breaks and invisible characters picked up
// while copying: they break the request, and fetch's error quotes the key.
function cleanKey(raw: string | undefined): string | undefined {
  return raw?.replace(/[^\x21-\x7e]/g, "");
}

export function requireOpenAIKey(): string {
  const key = cleanKey(process.env.OPENAI_API_KEY || stored().OPENAI_API_KEY);
  if (!key) {
    throw new Error(
      "OPENAI_API_KEY is not set. Create one at https://platform.openai.com/api-keys.",
    );
  }
  return key;
}

// OpenAI-compatible base URL (override for Azure/proxies); defaults to OpenAI.
export function openaiBaseUrl(): string {
  return (
    process.env.OPENAI_BASE_URL ||
    env.OPENAI_BASE_URL ||
    "https://api.openai.com/v1"
  ).replace(/\/+$/, "");
}

export function requireGeminiKey(): string {
  const key = cleanKey(env.GEMINI_API_KEY ?? stored().GEMINI_API_KEY);
  if (!key) {
    throw new Error(
      "GEMINI_API_KEY is not set. Get one at https://aistudio.google.com/app/apikey, or run `multimodal-mcp login`.",
    );
  }
  return key;
}

// Vertex auth is via Application Default Credentials (GOOGLE_APPLICATION_CREDENTIALS
// or `gcloud auth application-default login`); only project + location are passed.
export function requireVertexConfig(): { project: string; location: string } {
  const project = env.GCP_PROJECT_ID ?? stored().GCP_PROJECT_ID;
  if (!project) {
    throw new Error(
      "GCP_PROJECT_ID is not set. Required for the Vertex backend (with Application Default Credentials). Set it or run `multimodal-mcp login`. See https://cloud.google.com/vertex-ai/docs/start/cloud-environment",
    );
  }
  return { project, location: vertexLocation() };
}

export function vertexLocation(): string {
  return env.GCP_LOCATION ?? stored().GCP_LOCATION ?? "global";
}
