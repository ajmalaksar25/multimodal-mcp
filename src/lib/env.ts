import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Credentials,
  credentialsPath,
  loadStoredCredentials,
} from "./credentials.js";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(moduleDir, "..", "..");
for (const name of [".env.local", ".env"]) {
  const candidate = resolve(packageRoot, name);
  if (existsSync(candidate)) {
    process.loadEnvFile(candidate);
  }
}

export type Backend = "gemini" | "vertex";

export function defaultBackend(): Backend {
  const name = process.env.MULTIMODAL_GOOGLE_BACKEND || "gemini";
  if (name !== "gemini" && name !== "vertex") {
    throw new Error(
      `MULTIMODAL_GOOGLE_BACKEND must be gemini or vertex, not "${name}".`,
    );
  }
  return name;
}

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

export function isOffline(): boolean {
  const v = process.env.MULTIMODAL_MCP_OFFLINE;
  return v === "1" || v === "true";
}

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

// The Claude Code plugin sends its key under this name, because it sends an
// empty value when none was entered, which would replace a key from the shell.
const PLUGIN_KEY = "MULTIMODAL_GEMINI_API_KEY";

const setting = (key: keyof Credentials): string | undefined =>
  (key === "GEMINI_API_KEY" && process.env[PLUGIN_KEY]) ||
  process.env[key] ||
  stored()[key];

function configured(key: keyof Credentials): boolean {
  try {
    return Boolean(setting(key));
  } catch {
    return false;
  }
}

export const geminiConfigured = (): boolean => configured("GEMINI_API_KEY");
export const vertexConfigured = (): boolean => configured("GCP_PROJECT_ID");
export const openaiConfigured = (): boolean => configured("OPENAI_API_KEY");
export const openrouterConfigured = (): boolean =>
  configured("OPENROUTER_API_KEY");

// Keys are printable ASCII. Drop line breaks and invisible characters picked up
// while copying: they break the request, and fetch's error quotes the key.
function cleanKey(raw: string | undefined): string | undefined {
  return raw?.replace(/[^\x21-\x7e]/g, "");
}

export function requireOpenAIKey(): string {
  const key = cleanKey(setting("OPENAI_API_KEY"));
  if (!key) {
    throw new Error(
      "OPENAI_API_KEY is not set. Create one at https://platform.openai.com/api-keys.",
    );
  }
  return key;
}

export function requireOpenRouterKey(): string {
  const key = cleanKey(setting("OPENROUTER_API_KEY"));
  if (!key) {
    throw new Error(
      "OPENROUTER_API_KEY is not set. Create a free one at https://openrouter.ai/settings/keys, or run `multimodal-mcp login`.",
    );
  }
  return key;
}

export function openaiBaseUrl(): string {
  return (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(
    /\/+$/,
    "",
  );
}

export function requireGeminiKey(): string {
  const key = cleanKey(setting("GEMINI_API_KEY"));
  if (!key) {
    throw new Error(
      "GEMINI_API_KEY is not set. Get one at https://aistudio.google.com/app/apikey, or run `multimodal-mcp login`.",
    );
  }
  return key;
}

export function requireVertexConfig(): { project: string; location: string } {
  const project = setting("GCP_PROJECT_ID");
  if (!project) {
    throw new Error(
      "GCP_PROJECT_ID is not set. Required for the Vertex backend (with Application Default Credentials). Set it or run `multimodal-mcp login`. See https://cloud.google.com/vertex-ai/docs/start/cloud-environment",
    );
  }
  return { project, location: vertexLocation() };
}

export function vertexLocation(): string {
  return setting("GCP_LOCATION") ?? "global";
}
