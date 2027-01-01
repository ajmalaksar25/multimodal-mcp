#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { budgetStatus } from "./lib/budget.js";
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
import { errorMessage } from "./lib/errors.js";
import { detectMime } from "./lib/media.js";
import { openBrowser } from "./lib/open.js";
import { isEntryPoint } from "./lib/paths.js";
import {
  aggregate,
  type GroupStat,
  loggingDisabled,
  readUsage,
} from "./lib/usage.js";
import {
  type Capability,
  defaultProviderId,
  listModels,
  priceLabel,
  qualifiedId,
  validateProvider,
} from "./models/registry.js";
import { runStdioServer } from "./server.js";
import { handleAnalyzeAudio } from "./tools/analyzeAudio.js";
import { handleAnalyzeImage } from "./tools/analyzeImage.js";
import { handleAnalyzeVideo } from "./tools/analyzeVideo.js";
import { handleGenerateImage } from "./tools/generateImage.js";
import { handleGenerateText } from "./tools/generateText.js";
import { handleGenerateVideo } from "./tools/generateVideo.js";

const HELP = `multimodal-mcp — Gemini, Vertex AI, OpenAI and OpenRouter models for agents and the terminal

Usage:
  multimodal-mcp <command> [options]

Commands:
  setup                          Guided first-run: open the key page, paste, verify, store
  doctor [--provider p]           Report configured credentials + test connectivity
  serve                          Run the MCP server over stdio (for Claude Code, etc.)
  login                          Store credentials, encrypted, under ~/.multimodal-mcp
  logout                         Delete the stored credentials
  models [--capability c] [--provider p] [--refresh] [--json]
                                 List the models on offer (--refresh asks the providers now)
  text <prompt> [--model m] [--provider p]
                                 Generate text
  analyze <file|url>... [--prompt p] [--model m] [--provider p]
          [--start 12] [--end 15] [--fps 12]
                                 Describe/transcribe images, audio or video: local files,
                                 URLs or YouTube links (several files, one question).
                                 --start/--end (seconds) and --fps zoom into a video
  generate <prompt> [--out dir] [--model m] [--provider p] [--ref path]...
           [--aspect 16:9] [--size 2K] [--confirm-paid]
                                 Generate or edit an image (repeat --ref for image-to-image)
  video <prompt> [--out dir] [--model m] [--ref path] [--duration 8]
           [--aspect 16:9] [--resolution 720p] [--audio] [--confirm-paid]
                                 Generate a video (long-running, paid — needs --confirm-paid)
  stats [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--by-day] [--json]
                                 Show local usage: calls, tokens, and estimated cost
  dashboard [--port 7777] [--open]
                                 Serve the usage dashboard (local web UI) until Ctrl+C

Providers: gemini (GEMINI_API_KEY), vertex (GCP_PROJECT_ID + ADC), openai (OPENAI_API_KEY),
  openrouter (OPENROUTER_API_KEY, free models only).
Pass --provider <id> (or a provider-qualified model, e.g. openai:<model id>) to route.
Set MULTIMODAL_GOOGLE_BACKEND (gemini|vertex) or MULTIMODAL_DEFAULT_PROVIDER to change the default.
Usage is logged locally to ~/.multimodal-mcp/usage.jsonl (set MULTIMODAL_MCP_NO_USAGE_LOG=1 to disable).
Set MULTIMODAL_MCP_ALLOWED_DIRS to limit the folders files are read from and written to.
Set DAILY_BUDGET_USD to refuse model calls once today's estimated spend reaches it.
`;

interface CliResult {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

class CliExit extends Error {}

function fail(message: string): never {
  console.error(message);
  process.exitCode = 1;
  throw new CliExit(message);
}

export function emit(result: CliResult): void {
  const [answer, cost] = result.content ?? [];
  if (result.isError) {
    fail([answer, cost].flatMap((c) => c?.text ?? []).join("\n"));
  }
  console.log(answer?.text ?? "");
  if (cost) console.error(cost.text);
}

function safeLoad(): Credentials {
  try {
    return loadStoredCredentials();
  } catch {
    return {};
  }
}

async function verifyProvider(provider: string): Promise<boolean> {
  process.stdout.write(`Verifying ${provider} access… `);
  try {
    await validateProvider(provider);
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

interface KeyProvider {
  name: string;
  setting: "GEMINI_API_KEY" | "OPENAI_API_KEY" | "OPENROUTER_API_KEY";
  keyPage: string;
}

const KEY_PROVIDERS: Record<string, KeyProvider> = {
  gemini: {
    name: "Gemini",
    setting: "GEMINI_API_KEY",
    keyPage: "https://aistudio.google.com/app/apikey",
  },
  openai: {
    name: "OpenAI",
    setting: "OPENAI_API_KEY",
    keyPage: "https://platform.openai.com/api-keys",
  },
  openrouter: {
    name: "OpenRouter",
    setting: "OPENROUTER_API_KEY",
    keyPage: "https://openrouter.ai/settings/keys",
  },
};

export async function promptAndSave(
  prompts: Prompter,
  offerKeyPage: boolean,
): Promise<string> {
  let creds: Credentials = {};
  try {
    creds = loadStoredCredentials();
  } catch (error) {
    console.log(
      `${errorMessage(error)}\nSaving new credentials will replace that file.`,
    );
  }
  const provider =
    (await prompts.ask(
      "Provider [gemini/vertex/openai/openrouter] (gemini): ",
    )) || "gemini";
  const keyed = Object.hasOwn(KEY_PROVIDERS, provider)
    ? KEY_PROVIDERS[provider]
    : undefined;
  if (!keyed && provider !== "vertex") {
    fail(`Unknown provider "${provider}"; nothing saved.`);
  }
  if (!keyed) {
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
    const { name, setting, keyPage } = keyed;
    if (offerKeyPage) {
      const open = (
        await prompts.ask(`Open ${keyPage} to create a key? [Y/n]: `)
      ).toLowerCase();
      if (open !== "n") openBrowser(keyPage);
    }
    creds[setting] =
      (await prompts.askSecret(`${name} API key: `)) || creds[setting];
    if (!creds[setting]) fail("No API key entered; nothing saved.");
  }
  saveCredentials(creds);
  console.log(`Saved encrypted credentials to ${credentialsPath()}.`);
  const inEnv = keyed && process.env[keyed.setting];
  if (keyed && inEnv && inEnv !== creds[keyed.setting]) {
    console.log(
      `${keyed.setting} is also set in the environment and wins over the saved key, so that is the key checked below.`,
    );
  }
  return provider;
}

async function askForCredentials(offerKeyPage: boolean): Promise<string> {
  // Buffered-line races make sequential readline questions unreliable on a
  // non-TTY stream.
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
  const provider = await askForCredentials(false);
  if (!process.env.MULTIMODAL_MCP_PASSPHRASE) {
    console.log(
      "Sealed with a local key file (~/.multimodal-mcp/key) — this prevents accidental leaks (commits, syncs, plaintext config), but the key sits beside the data. For genuine at-rest protection and portability across machines, set MULTIMODAL_MCP_PASSPHRASE before login.",
    );
  }
  await verifyProvider(provider);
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
  const models = await listModels({
    capability: values.capability as Capability | undefined,
    provider: values.provider,
    includePaid: values["include-paid"] ? true : undefined,
    refresh: values.refresh,
  });
  if (values.json) {
    const rows = models.map((m) => ({ ...m, qualifiedId: qualifiedId(m) }));
    console.log(JSON.stringify({ models: rows, count: rows.length }, null, 2));
    return;
  }
  for (const m of models) {
    const tier = m.costTier ? `, ${m.costTier}` : "";
    const price = priceLabel(m);
    console.log(
      `${qualifiedId(m)}  [${m.provider}${tier}]  ${m.capabilities.join(", ")}${price && price !== m.costTier ? `  ~${price}` : ""}`,
    );
  }
  console.log(`\n${models.length} models`);
}

async function cmdText(prompt: string, values: Values): Promise<void> {
  if (!prompt)
    fail("Usage: multimodal-mcp text <prompt> [--model m] [--provider p]");
  emit(
    await handleGenerateText({
      prompt,
      model: values.model,
      provider: values.provider,
      backend: values.backend,
    }),
  );
}

function numberFlag(name: string, value?: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) fail(`Invalid --${name}: ${value}`);
  return number;
}

export async function cmdAnalyze(
  files: string[],
  values: Values,
): Promise<void> {
  const [file, ...more] = files;
  if (!file) {
    fail(
      "Usage: multimodal-mcp analyze <file|url>... [--prompt p] [--model m] [--provider p]",
    );
  }
  const input = more.length > 0 ? files : file;
  const common = {
    prompt: values.prompt,
    model: values.model,
    provider: values.provider,
    backend: values.backend,
  };
  if (detectMime(file, "image")) {
    emit(await handleAnalyzeImage({ image: input, ...common }));
  } else if (detectMime(file, "audio")) {
    emit(await handleAnalyzeAudio({ audio: input, ...common }));
  } else if (detectMime(file, "video")) {
    emit(
      await handleAnalyzeVideo({
        video: input,
        ...common,
        start_sec: numberFlag("start", values.start),
        end_sec: numberFlag("end", values.end),
        fps: numberFlag("fps", values.fps),
      }),
    );
  } else {
    fail(
      `Unsupported file type by extension: ${file}. Supported: image, audio, or video. Use the MCP tools with mime_type to override.`,
    );
  }
}

async function cmdGenerate(prompt: string, values: Values): Promise<void> {
  if (!prompt)
    fail("Usage: multimodal-mcp generate <prompt> [--ref path]... [options]");
  const result = await handleGenerateImage({
    prompt,
    model: values.model,
    provider: values.provider,
    backend: values.backend,
    output_dir: values.out,
    input_images: values.ref,
    aspect_ratio: values.aspect,
    image_size: values.size,
    confirm_paid: values["confirm-paid"] ? true : undefined,
  });
  emit(result);
}

async function cmdVideo(prompt: string, values: Values): Promise<void> {
  if (!prompt)
    fail("Usage: multimodal-mcp video <prompt> [--ref path] [options]");
  const duration = numberFlag("duration", values.duration);
  const result = await handleGenerateVideo({
    prompt,
    model: values.model,
    provider: values.provider,
    backend: values.backend,
    output_dir: values.out,
    input_images: values.ref,
    duration_sec: duration,
    aspect_ratio: values.aspect,
    resolution: values.resolution,
    negative_prompt: values.negative,
    generate_audio: values.audio ? true : undefined,
    confirm_paid: values["confirm-paid"] ? true : undefined,
  });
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
  const status = await budgetStatus();
  if (status) {
    console.log(
      `Daily budget: ${fmtUsd(status.budget)} — ~${fmtUsd(status.spentToday)} spent today (UTC)`,
    );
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
}

const MCP_ADD_HINT =
  "claude mcp add --scope user multimodal -- npx -y @ajmalaksar/multimodal-mcp serve";

async function cmdSetup(): Promise<void> {
  const ok = await verifyProvider(await askForCredentials(true));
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
  const provider = values.provider ?? values.backend ?? defaultProviderId();
  const stored = safeLoad();
  const source = (key: keyof Credentials): string =>
    process.env[key] ? "env" : stored[key] ? "stored" : "none";
  const project = process.env.GCP_PROJECT_ID || stored.GCP_PROJECT_ID;
  const budget = dailyBudgetUsd();
  console.log("multimodal-mcp doctor");
  console.log(`  config dir:      ${configDir()}`);
  console.log(`  provider:        ${defaultProviderId()}`);
  console.log(`  gemini key:      ${source("GEMINI_API_KEY")}`);
  console.log(`  openai key:      ${source("OPENAI_API_KEY")}`);
  console.log(`  openrouter key:  ${source("OPENROUTER_API_KEY")}`);
  console.log(`  vertex project:  ${project ?? "none"}`);
  console.log(`  usage logging:   ${loggingDisabled() ? "off" : "on"}`);
  console.log(`  daily budget:    ${budget != null ? `$${budget}` : "none"}`);
  await verifyProvider(provider);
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
      start: { type: "string" },
      end: { type: "string" },
      fps: { type: "string" },
      resolution: { type: "string" },
      negative: { type: "string" },
      audio: { type: "boolean" },
      "confirm-paid": { type: "boolean" },
      capability: { type: "string" },
      provider: { type: "string" },
      "include-paid": { type: "boolean" },
      refresh: { type: "boolean" },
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
    case undefined:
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

if (isEntryPoint(import.meta.url)) {
  main().catch((err) => {
    if (err instanceof CliExit) return;
    console.error(errorMessage(err));
    process.exitCode = 1;
  });
}
