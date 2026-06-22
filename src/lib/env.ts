import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { type Credentials, loadStoredCredentials } from "./credentials.js";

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
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error(`Invalid environment: ${parsed.error.message}`);
}

export const env = parsed.data;

// Encrypted store is consulted only when an env var is absent, so env always wins.
let _stored: Credentials | null = null;
function stored(): Credentials {
  if (_stored === null) _stored = loadStoredCredentials();
  return _stored;
}

export function requireGeminiKey(): string {
  const key = env.GEMINI_API_KEY ?? stored().GEMINI_API_KEY;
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
  const location = env.GCP_LOCATION ?? stored().GCP_LOCATION ?? "global";
  return { project, location };
}
