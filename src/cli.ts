#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { detectAudioMimeType } from "./lib/audio.js";
import {
  clearCredentials,
  type Credentials,
  credentialsPath,
  loadStoredCredentials,
  saveCredentials,
} from "./lib/credentials.js";
import { detectImageMimeType } from "./lib/image.js";
import { detectVideoMimeType } from "./lib/video.js";
import type { Capability, Provider } from "./models/registry.js";
import type { Backend } from "./providers/gemini.js";
import { runStdioServer } from "./server.js";
import { handleAnalyzeAudio } from "./tools/analyzeAudio.js";
import { handleAnalyzeImage } from "./tools/analyzeImage.js";
import { handleAnalyzeVideo } from "./tools/analyzeVideo.js";
import { handleGenerateImage } from "./tools/generateImage.js";
import { handleGenerateText } from "./tools/generateText.js";
import { handleListModels } from "./tools/listModels.js";

const HELP = `multimodal-mcp — Google multimodal models for agents and the terminal

Usage:
  multimodal-mcp <command> [options]

Commands:
  serve                          Run the MCP server over stdio (for Claude Code, etc.)
  login                          Store credentials, encrypted, under ~/.multimodal-mcp
  logout                         Delete the stored credentials
  models [--capability c] [--provider p] [--include-paid] [--json]
                                 List models in the registry
  text <prompt> [--model m] [--backend b]
                                 Generate text
  analyze <file> [--prompt p] [--model m] [--backend b]
                                 Describe/transcribe a local image, audio, or video file
  generate <prompt> [--out dir] [--model m] [--backend b] [--ref path]...
           [--aspect 16:9] [--size 2K] [--confirm-paid]
                                 Generate or edit an image (repeat --ref for image-to-image)

Backends: gemini (default; GEMINI_API_KEY) or vertex (GCP_PROJECT_ID + ADC).
Set MULTIMODAL_GOOGLE_BACKEND to change the default for every command.
`;

interface CliResult {
  content?: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function textOf(result: CliResult): string {
  return result.content?.[0]?.text ?? "";
}

function emit(result: CliResult): void {
  if (result.isError) fail(textOf(result));
  console.log(textOf(result));
}

function asBackend(value: string | undefined): Backend | undefined {
  if (value === undefined) return undefined;
  if (value === "gemini" || value === "vertex") return value;
  fail(`Invalid --backend: ${value}. Use "gemini" or "vertex".`);
}

function safeLoad(): Credentials {
  try {
    return loadStoredCredentials();
  } catch {
    return {};
  }
}

async function readAllStdinLines(): Promise<string[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").split(/\r?\n/);
}

async function cmdLogin(): Promise<void> {
  const interactive = process.stdin.isTTY === true;

  // Interactive: readline with masked secret entry. Piped: read all of stdin
  // once and answer prompts in order (buffered-line races make sequential
  // readline questions unreliable on a non-TTY stream).
  const prompts = makePrompter(interactive, interactive ? [] : await readAllStdinLines());

  try {
    const creds: Credentials = { ...safeLoad() };
    const backend =
      (await prompts.ask("Backend [gemini/vertex] (gemini): ")) || "gemini";
    if (backend === "vertex") {
      creds.GCP_PROJECT_ID =
        (await prompts.ask("GCP project id: ")) || creds.GCP_PROJECT_ID;
      creds.GCP_LOCATION =
        (await prompts.ask("GCP location (global): ")) ||
        creds.GCP_LOCATION ||
        "global";
      console.log(
        "Vertex uses Application Default Credentials — run `gcloud auth application-default login` if you haven't.",
      );
    } else {
      const key = await prompts.askSecret("Gemini API key: ");
      if (key) creds.GEMINI_API_KEY = key;
    }
    saveCredentials(creds);
  } finally {
    prompts.close();
  }

  console.log(`Saved encrypted credentials to ${credentialsPath()}.`);
  if (!process.env.MULTIMODAL_MCP_PASSPHRASE) {
    console.log(
      "Sealed with a local key file (~/.multimodal-mcp/key) — this prevents accidental leaks (commits, syncs, plaintext config), but the key sits beside the data. For genuine at-rest protection and portability across machines, set MULTIMODAL_MCP_PASSPHRASE before login.",
    );
  }
}

interface Prompter {
  ask(query: string): Promise<string>;
  askSecret(query: string): Promise<string>;
  close(): void;
}

function makePrompter(interactive: boolean, lines: string[]): Prompter {
  if (!interactive) {
    let i = 0;
    const next = (query: string): Promise<string> => {
      process.stdout.write(query);
      const value = (lines[i++] ?? "").trim();
      process.stdout.write("\n");
      return Promise.resolve(value);
    };
    return { ask: next, askSecret: next, close: () => {} };
  }

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });
  let mask = false;
  let promptShown = false;
  const masked = rl as unknown as { _writeToOutput?: (s: string) => void };
  masked._writeToOutput = (s: string) => {
    if (!mask) process.stdout.write(s);
    else if (!promptShown) {
      process.stdout.write(s);
      promptShown = true;
    } else if (s.includes("\n")) process.stdout.write("\n");
  };
  return {
    ask: async (query) => {
      mask = false;
      return (await rl.question(query)).trim();
    },
    askSecret: async (query) => {
      mask = true;
      promptShown = false;
      const answer = (await rl.question(query)).trim();
      mask = false;
      return answer;
    },
    close: () => rl.close(),
  };
}

type Values = ReturnType<typeof parse>["values"];

async function cmdModels(values: Values): Promise<void> {
  const result = (await handleListModels({
    capability: values.capability as Capability | undefined,
    provider: values.provider as Provider | undefined,
    include_paid: values["include-paid"] ? true : undefined,
  })) as CliResult;
  if (result.isError) fail(textOf(result));
  if (values.json) {
    console.log(textOf(result));
    return;
  }
  const sc = result.structuredContent as
    | {
        models: Array<{
          id: string;
          provider: string;
          costTier: string;
          capabilities: string[];
        }>;
        count: number;
      }
    | undefined;
  if (!sc) return;
  for (const m of sc.models) {
    console.log(
      `${m.id}  [${m.provider}, ${m.costTier}]  ${m.capabilities.join(", ")}`,
    );
  }
  console.log(`\n${sc.count} models`);
}

async function cmdText(prompt: string, values: Values): Promise<void> {
  if (!prompt) fail("Usage: multimodal-mcp text <prompt> [--model m] [--backend b]");
  emit(
    (await handleGenerateText({
      prompt,
      model: values.model,
      backend: asBackend(values.backend),
    })) as CliResult,
  );
}

async function cmdAnalyze(file: string | undefined, values: Values): Promise<void> {
  if (!file) {
    fail("Usage: multimodal-mcp analyze <file> [--prompt p] [--model m] [--backend b]");
  }
  const common = {
    prompt: values.prompt,
    model: values.model,
    backend: asBackend(values.backend),
  };
  let result: CliResult;
  if (detectImageMimeType(file)) {
    result = (await handleAnalyzeImage({ image: file, ...common })) as CliResult;
  } else if (detectAudioMimeType(file)) {
    result = (await handleAnalyzeAudio({ audio: file, ...common })) as CliResult;
  } else if (detectVideoMimeType(file)) {
    result = (await handleAnalyzeVideo({ video: file, ...common })) as CliResult;
  } else {
    fail(
      `Unsupported file type by extension: ${file}. Supported: image, audio, or video. Use the MCP tools with mime_type to override.`,
    );
  }
  emit(result);
}

async function cmdGenerate(prompt: string, values: Values): Promise<void> {
  if (!prompt) fail("Usage: multimodal-mcp generate <prompt> [--ref path]... [options]");
  const result = (await handleGenerateImage({
    prompt,
    model: values.model,
    backend: asBackend(values.backend),
    output_dir: values.out,
    input_images: values.ref,
    aspect_ratio: values.aspect,
    image_size: values.size,
    confirm_paid: values["confirm-paid"] ? true : undefined,
  })) as CliResult;
  if (result.isError) fail(textOf(result));
  console.log(textOf(result));
}

function parse() {
  return parseArgs({
    allowPositionals: true,
    options: {
      model: { type: "string" },
      backend: { type: "string" },
      prompt: { type: "string" },
      out: { type: "string" },
      ref: { type: "string", multiple: true },
      aspect: { type: "string" },
      size: { type: "string" },
      "confirm-paid": { type: "boolean" },
      capability: { type: "string" },
      provider: { type: "string" },
      "include-paid": { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
}

async function main(): Promise<void> {
  const { values, positionals } = parse();
  const [cmd, ...rest] = positionals;

  if (values.help || cmd === "help" || (!cmd && process.stdin.isTTY)) {
    console.log(HELP);
    return;
  }

  switch (cmd) {
    case undefined: // launched by an MCP host over stdio (no TTY)
    case "serve":
      await runStdioServer();
      break;
    case "login":
      await cmdLogin();
      break;
    case "logout":
      clearCredentials();
      console.log("Removed stored credentials.");
      break;
    case "models":
      await cmdModels(values);
      break;
    case "text":
      await cmdText(rest.join(" ") || (values.prompt ?? ""), values);
      break;
    case "analyze":
      await cmdAnalyze(rest[0], values);
      break;
    case "generate":
      await cmdGenerate(rest.join(" ") || (values.prompt ?? ""), values);
      break;
    default:
      fail(`Unknown command: ${cmd}\n\n${HELP}`);
  }
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
