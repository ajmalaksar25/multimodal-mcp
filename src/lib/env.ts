import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { loadStoredCredentials } from "./credentials.js";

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
// or in tests. Returns undefined unless a positive finite number is configured.
export function dailyBudgetUsd(): number | undefined {
  const raw = process.env.DAILY_BUDGET_USD;
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

// The encrypted store is consulted only when an env var is absent, so env always
// wins. It is read each time: a running server must see a later `login`.
export function requireGeminiKey(): string {
  const raw = env.GEMINI_API_KEY ?? loadStoredCredentials().GEMINI_API_KEY;
  // Keys are printable ASCII. Drop line breaks and invisible characters picked up
  // while copying: they break the request, and fetch's error quotes the key.
  const key = raw?.replace(/[^\x21-\x7e]/g, "");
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
  const project = env.GCP_PROJECT_ID ?? loadStoredCredentials().GCP_PROJECT_ID;
  if (!project) {
    throw new Error(
      "GCP_PROJECT_ID is not set. Required for the Vertex backend (with Application Default Credentials). Set it or run `multimodal-mcp login`. See https://cloud.google.com/vertex-ai/docs/start/cloud-environment",
    );
  }
  return { project, location: vertexLocation() };
}

export function vertexLocation(): string {
  return env.GCP_LOCATION ?? loadStoredCredentials().GCP_LOCATION ?? "global";
}
