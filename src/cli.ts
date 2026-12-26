#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { detectAudioMimeType } from "./lib/audio.js";
import {
  type Credentials,
  clearCredentials,
  configDir,
  credentialsPath,
  loadStoredCredentials,
  saveCredentials,
} from "./lib/credentials.js";
import { startDashboard } from "./lib/dashboard.js";
import { dailyBudgetUsd } from "./lib/env.js";
import { detectImageMimeType } from "./lib/image.js";
import { openBrowser } from "./lib/open.js";
import { isEntryPoint } from "./lib/paths.js";
import {
  aggregate,
  checkDailyBudget,
  type GroupStat,
  loggingDisabled,
  readUsage,
} from "./lib/usage.js";
import { detectVideoMimeType } from "./lib/video.js";
import {
  type Capability,
  type ProviderModel,
  priceLabel,
} from "./models/registry.js";
import {
  type Backend,
  defaultBackend,
  validateBackend,
} from "./providers/gemini.js";
import { runStdioServer } from "./server.js";
import { handleAnalyzeAudio } from "./tools/analyzeAudio.js";
import { handleAnalyzeImage } from "./tools/analyzeImage.js";
import { handleAnalyzeVideo } from "./tools/analyzeVideo.js";
import { handleGenerateImage } from "./tools/generateImage.js";
import { handleGenerateText } from "./tools/generateText.js";
import { handleGenerateVideo } from "./tools/generateVideo.js";
import { handleListModels } from "./tools/listModels.js";

const HELP = `multimodal-mcp — Google multimodal models for agents and the terminal

Usage:
  multimodal-mcp <command> [options]

Commands:
  setup                          Guided first-run: open the key page, paste, verify, store
  doctor [--backend b]           Report configured credentials + test connectivity
  serve                          Run the MCP server over stdio (for Claude Code, etc.)
  login                          Store credentials, encrypted, under ~/.multimodal-mcp
  logout                         Delete the stored credentials
  models [--capability c] [--provider p] [--include-paid] [--json]
                                 List models in the registry
  text <prompt> [--model m] [--backend b]
                                 Generate text
  analyze <file|url>... [--prompt p] [--model m] [--backend b]
                                 Describe/transcribe images, audio or video: local files,
                                 URLs or YouTube links (several files, one question)
  generate <prompt> [--out dir] [--model m] [--backend b] [--ref path]...
           [--aspect 16:9] [--size 2K] [--confirm-paid]
                                 Generate or edit an image (repeat --ref for image-to-image)
  video <prompt> [--out dir] [--model m] [--ref path] [--duration 8]
           [--aspect 16:9] [--resolution 720p] [--audio] [--confirm-paid]
                                 Generate a video (Veo; long-running, paid — needs --confirm-paid)
  stats [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--by-day] [--json]
                                 Show local usage: calls, tokens, and estimated cost
  dashboard [--port 7777] [--open]
                                 Serve the usage dashboard (local web UI) until Ctrl+C

Providers: gemini (GEMINI_API_KEY), vertex (GCP_PROJECT_ID + ADC), openai (OPENAI_API_KEY).
Pass --provider <id> (or a provider-qualified model, e.g. openai:gpt-image-1) to route.
Set MULTIMODAL_GOOGLE_BACKEND (gemini|vertex) or MULTIMODAL_DEFAULT_PROVIDER to change the default.
Usage is logged locally to ~/.multimodal-mcp/usage.jsonl (set MULTIMODAL_MCP_NO_USAGE_LOG=1 to disable).
Set DAILY_BUDGET_USD to refuse model calls once today's estimated spend reaches it.
`;

interface CliResult {
  content?: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

// Thrown to abort a command. We set exitCode and unwind to main()'s catch
// rather than process.exit() so in-flight sockets close cleanly — a hard
// process.exit() mid-request trips a libuv assertion on Windows.
class CliExit extends Error {}

function fail(message: string): never {
  console.error(message);
  process.exitCode = 1;
  throw new CliExit(message);
}

function textOf(result: CliResult): string {
  return result.content?.[0]?.text ?? "";
}

// The answer goes to stdout; what the call cost goes to stderr, so piping the
// answer still gets only the answer.
export function emit(result: CliResult): void {
  const [answer, cost] = result.content ?? [];
  if (result.isError) {
    fail([answer, cost].flatMap((c) => c?.text ?? []).join("\n"));
  }
  console.log(answer?.text ?? "");
  if (cost) console.error(cost.text);
}

export function asBackend(value: string | undefined): Backend | undefined {
  if (value === undefined) return undefined;
  if (value === "gemini" || value === "vertex") return value;
  fail(`Invalid --backend: ${value}. Use "gemini" or "vertex".`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function safeLoad(): Credentials {
  try {
    return loadStoredCredentials();
  } catch {
    return {};
  }
}

// Live auth/connectivity check with a friendly ✓/✗ line (never throws).
async function verifyBackend(backend: Backend): Promise<boolean> {
  process.stdout.write(`Verifying ${backend} access… `);
  try {
    await validateBackend(backend);
    console.log("✓ ok");
    return true;
  } catch (error) {
    console.log(`✗ ${errorMessage(error)}`);
    return false;
  }
}

async function readAllStdinLines(): Promise<string[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").split(/\r?\n/);
}

const AISTUDIO_KEY_URL = "https://aistudio.google.com/app/apikey";

// Shared by `login` and `setup`: ask for the backend and its credentials, store
// them encrypted, and return the backend to verify.
export async function promptAndSave(
  prompts: Prompter,
  offerKeyPage: boolean,
): Promise<Backend> {
  let creds: Credentials = {};
  try {
    creds = loadStoredCredentials();
  } catch (error) {
    console.log(
      `${errorMessage(error)}\nSaving new credentials will replace that file.`,
    );
  }
  const backend: Backend =
    (await prompts.ask("Backend [gemini/vertex] (gemini): ")) === "vertex"
      ? "vertex"
      : "gemini";
  if (backend === "vertex") {
    creds.GCP_PROJECT_ID =
      (await prompts.ask("GCP project id: ")) || creds.GCP_PROJECT_ID;
    if (!creds.GCP_PROJECT_ID) fail("No project id entered; nothing saved.");
    creds.GCP_LOCATION =
      (await prompts.ask("GCP location (global): ")) ||
      creds.GCP_LOCATION ||
      "global";
    console.log(
      "Vertex uses Application Default Credentials (no API key). Run `gcloud auth application-default login` if you haven't.",
    );
  } else {
    if (offerKeyPage) {
      const open = (
        await prompts.ask(`Open ${AISTUDIO_KEY_URL} to create a key? [Y/n]: `)
      ).toLowerCase();
      if (open !== "n") openBrowser(AISTUDIO_KEY_URL);
    }
    creds.GEMINI_API_KEY =
      (await prompts.askSecret("Gemini API key: ")) || creds.GEMINI_API_KEY;
    if (!creds.GEMINI_API_KEY) fail("No API key entered; nothing saved.");
  }
  saveCredentials(creds);
  console.log(`Saved encrypted credentials to ${credentialsPath()}.`);
  if (
    backend === "gemini" &&
    process.env.GEMINI_API_KEY &&
    process.env.GEMINI_API_KEY !== creds.GEMINI_API_KEY
  ) {
    console.log(
      "GEMINI_API_KEY is also set in the environment and wins over the saved key, so that is the key checked below.",
    );
  }
  return backend;
}

async function askForCredentials(offerKeyPage: boolean): Promise<Backend> {
  // Interactive: readline with hidden secret entry. Piped: read all of stdin
  // once and answer prompts in order (buffered-line races make sequential
  // readline questions unreliable on a non-TTY stream).
  const interactive = process.stdin.isTTY === true;
  if (!interactive) {
    console.log("No terminal: reading the answers from stdin, one per line.");
  }
  const prompts = makePrompter(
    interactive,
    interactive ? [] : await readAllStdinLines(),
  );
  try {
    return await promptAndSave(prompts, offerKeyPage);
  } finally {
    prompts.close();
  }
}

async function cmdLogin(): Promise<void> {
  const backend = await askForCredentials(false);
  if (!process.env.MULTIMODAL_MCP_PASSPHRASE) {
    console.log(
      "Sealed with a local key file (~/.multimodal-mcp/key) — this prevents accidental leaks (commits, syncs, plaintext config), but the key sits beside the data. For genuine at-rest protection and portability across machines, set MULTIMODAL_MCP_PASSPHRASE before login.",
    );
  }
  await verifyBackend(backend);
}

interface Prompter {
  ask(query: string): Promise<string>;
  askSecret(query: string): Promise<string>;
  close(): void;
}

export function makePrompter(
  interactive: boolean,
  lines: string[],
  input: NodeJS.ReadableStream = process.stdin,
): Prompter {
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

  let muted = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input, output, terminal: true });
  return {
    ask: async (query) => (await rl.question(query)).trim(),
    askSecret: async (query) => {
      process.stdout.write(query);
      muted = true;
      const answer = (await rl.question("")).trim();
      muted = false;
      process.stdout.write("\n");
      return answer;
    },
    close: () => rl.close(),
  };
}

type Values = ReturnType<typeof parse>["values"];

export async function cmdModels(values: Values): Promise<void> {
  const result = (await handleListModels({
    capability: values.capability as Capability | undefined,
    provider: values.provider,
    include_paid: values["include-paid"] ? true : undefined,
  })) as CliResult;
  if (result.isError) fail(textOf(result));
  if (values.json) {
    console.log(textOf(result));
    return;
  }
  const sc = result.structuredContent as
    | { models: Array<ProviderModel & { qualifiedId: string }>; count: number }
    | undefined;
  if (!sc) return;
  for (const m of sc.models) {
    const tier = m.costTier ? `, ${m.costTier}` : "";
    const price = priceLabel(m);
    console.log(
      `${m.qualifiedId}  [${m.provider}${tier}]  ${m.capabilities.join(", ")}${price ? `  ~${price}` : ""}`,
    );
  }
  console.log(`\n${sc.count} models`);
}

async function cmdText(prompt: string, values: Values): Promise<void> {
  if (!prompt)
    fail("Usage: multimodal-mcp text <prompt> [--model m] [--backend b]");
  emit(
    (await handleGenerateText({
      prompt,
      model: values.model,
      provider: values.provider,
      backend: asBackend(values.backend),
    })) as CliResult,
  );
}

export async function cmdAnalyze(
  files: string[],
  values: Values,
): Promise<void> {
  const [file, ...more] = files;
  if (!file) {
    fail(
      "Usage: multimodal-mcp analyze <file|url>... [--prompt p] [--model m] [--backend b]",
    );
  }
  // Several files must be of one kind: the first one picks the tool.
  const input = more.length > 0 ? files : file;
  const common = {
    prompt: values.prompt,
    model: values.model,
    provider: values.provider,
    backend: asBackend(values.backend),
  };
  let result: CliResult;
  if (detectImageMimeType(file)) {
    result = (await handleAnalyzeImage({
      image: input,
      ...common,
    })) as CliResult;
  } else if (detectAudioMimeType(file)) {
    result = (await handleAnalyzeAudio({
      audio: input,
      ...common,
    })) as CliResult;
  } else if (detectVideoMimeType(file)) {
    result = (await handleAnalyzeVideo({
      video: input,
      ...common,
    })) as CliResult;
  } else {
    fail(
      `Unsupported file type by extension: ${file}. Supported: image, audio, or video. Use the MCP tools with mime_type to override.`,
    );
  }
  emit(result);
}

async function cmdGenerate(prompt: string, values: Values): Promise<void> {
  if (!prompt)
    fail("Usage: multimodal-mcp generate <prompt> [--ref path]... [options]");
  const result = (await handleGenerateImage({
    prompt,
    model: values.model,
    provider: values.provider,
    backend: asBackend(values.backend),
    output_dir: values.out,
    input_images: values.ref,
    aspect_ratio: values.aspect,
    image_size: values.size,
    confirm_paid: values["confirm-paid"] ? true : undefined,
  })) as CliResult;
  emit(result);
}

async function cmdVideo(prompt: string, values: Values): Promise<void> {
  if (!prompt)
    fail("Usage: multimodal-mcp video <prompt> [--ref path] [options]");
  const duration = values.duration ? Number(values.duration) : undefined;
  if (duration !== undefined && !Number.isFinite(duration)) {
    fail(`Invalid --duration: ${values.duration}`);
  }
  const result = (await handleGenerateVideo({
    prompt,
    model: values.model,
    provider: values.provider,
    backend: asBackend(values.backend),
    output_dir: values.out,
    input_images: values.ref,
    duration_sec: duration,
    aspect_ratio: values.aspect,
    resolution: values.resolution,
    negative_prompt: values.negative,
    generate_audio: values.audio ? true : undefined,
    confirm_paid: values["confirm-paid"] ? true : undefined,
  })) as CliResult;
  emit(result);
}

export function fmtUsd(n: number): string {
  if (n > 0 && n < 0.0001) return "<$0.0001";
  return n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(4)}`;
}

function fmtInt(n: number): string {
  return n.toLocaleString("en-US");
}

function printGroup(
  title: string,
  group: Record<string, GroupStat>,
  withDetail: boolean,
  sortByKey = false,
): void {
  const rows = Object.entries(group).sort((a, b) =>
    sortByKey ? a[0].localeCompare(b[0]) : b[1].calls - a[1].calls,
  );
  if (rows.length === 0) return;
  const keyW = Math.max(...rows.map(([k]) => k.length));
  console.log(`\n${title}`);
  for (const [key, g] of rows) {
    if (!withDetail) {
      console.log(
        `  ${key.padEnd(keyW)}  ${String(g.calls).padStart(4)} calls`,
      );
      continue;
    }
    const tokens = g.promptTokens + g.completionTokens;
    console.log(
      `  ${key.padEnd(keyW)}  ${String(g.calls).padStart(4)} calls  ${fmtInt(tokens).padStart(10)} tok  ${fmtUsd(g.costUsd)}`,
    );
  }
}

export async function cmdStats(values: Values): Promise<void> {
  const summary = aggregate(
    await readUsage({ since: values.since, until: values.until }),
  );
  if (values.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  if (summary.totalCalls === 0) {
    console.log("No usage logged yet.");
    return;
  }
  const range =
    summary.since && summary.until
      ? `  ${summary.since.slice(0, 10)} → ${summary.until.slice(0, 10)}`
      : "";
  const tokens = summary.totalPromptTokens + summary.totalCompletionTokens;
  console.log(`Usage${range}`);
  console.log(
    `${fmtInt(summary.totalCalls)} calls · ${fmtInt(tokens)} tokens · ~${fmtUsd(summary.totalCostUsd)} est. (paid-tier rates)`,
  );
  if (summary.callsWithoutCost > 0) {
    console.log(`(${summary.callsWithoutCost} call(s) have no price data)`);
  }
  const status = await checkDailyBudget();
  if (status) {
    console.log(
      `Daily budget: ${fmtUsd(status.budget)} — ~${fmtUsd(status.spentToday)} spent today (UTC)`,
    );
  }
  printGroup("By model", summary.byModel, true);
  printGroup("By tool", summary.byTool, false);
  printGroup("By backend", summary.byBackend, false);
  if (values["by-day"]) printGroup("By day", summary.byDay, true, true);
}

async function cmdDashboard(values: Values): Promise<void> {
  const port = values.port ? Number(values.port) : undefined;
  if (port !== undefined && !Number.isInteger(port)) {
    fail(`Invalid --port: ${values.port}`);
  }
  await startDashboard({ port, open: Boolean(values.open) });
  // The HTTP server keeps the process alive until Ctrl+C.
}

const MCP_ADD_HINT =
  "claude mcp add --scope user multimodal -- npx -y @ajmalaksar/multimodal-mcp serve";

// Guided first-run: pick a backend, (for gemini) open the key page + paste,
// store encrypted, verify access, and print the MCP-registration line.
async function cmdSetup(): Promise<void> {
  const ok = await verifyBackend(await askForCredentials(true));
  console.log(
    `\nRegister the MCP server with your agent (e.g. Claude Code):\n  ${MCP_ADD_HINT}`,
  );
  if (!ok) {
    console.log(
      "\nAccess check failed — re-run `multimodal-mcp setup`, or `multimodal-mcp doctor` to diagnose.",
    );
  }
}

async function cmdDoctor(values: Values): Promise<void> {
  const backend = asBackend(values.backend) ?? defaultBackend();
  const stored = safeLoad();
  const geminiSrc = process.env.GEMINI_API_KEY
    ? "env"
    : stored.GEMINI_API_KEY
      ? "stored"
      : "none";
  const openaiSrc = process.env.OPENAI_API_KEY
    ? "env"
    : stored.OPENAI_API_KEY
      ? "stored"
      : "none";
  const project = process.env.GCP_PROJECT_ID || stored.GCP_PROJECT_ID;
  const budget = dailyBudgetUsd();
  console.log("multimodal-mcp doctor");
  console.log(`  config dir:      ${configDir()}`);
  console.log(`  default backend: ${defaultBackend()}`);
  console.log(`  gemini key:      ${geminiSrc}`);
  console.log(`  openai key:      ${openaiSrc}`);
  console.log(`  vertex project:  ${project ?? "none"}`);
  console.log(`  usage logging:   ${loggingDisabled() ? "off" : "on"}`);
  console.log(`  daily budget:    ${budget != null ? `$${budget}` : "none"}`);
  await verifyBackend(backend);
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
      duration: { type: "string" },
      resolution: { type: "string" },
      negative: { type: "string" },
      audio: { type: "boolean" },
      "confirm-paid": { type: "boolean" },
      capability: { type: "string" },
      provider: { type: "string" },
      "include-paid": { type: "boolean" },
      since: { type: "string" },
      until: { type: "string" },
      "by-day": { type: "boolean" },
      port: { type: "string" },
      open: { type: "boolean" },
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
    case "setup":
      await cmdSetup();
      break;
    case "doctor":
      await cmdDoctor(values);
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
      await cmdAnalyze(rest, values);
      break;
    case "generate":
      await cmdGenerate(rest.join(" ") || (values.prompt ?? ""), values);
      break;
    case "video":
      await cmdVideo(rest.join(" ") || (values.prompt ?? ""), values);
      break;
    case "stats":
      await cmdStats(values);
      break;
    case "dashboard":
      await cmdDashboard(values);
      break;
    default:
      fail(`Unknown command: ${cmd}\n\n${HELP}`);
  }
}

// Only run when invoked directly (as the bin), not when imported by tests.
if (isEntryPoint(import.meta.url)) {
  main().catch((err) => {
    if (err instanceof CliExit) return; // message already printed, exitCode set
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
