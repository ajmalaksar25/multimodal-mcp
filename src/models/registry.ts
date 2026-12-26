import { createHash } from "node:crypto";
import {
  geminiConfigured,
  isOffline,
  openaiBaseUrl,
  openaiConfigured,
  requireGeminiKey,
  requireOpenAIKey,
  requireVertexConfig,
  vertexConfigured,
} from "../lib/env.js";
import { defaultBackend } from "../providers/gemini.js";
import { GoogleProvider } from "../providers/google.js";
import { OpenAIProvider } from "../providers/openai.js";
import type { Provider } from "../providers/types.js";
import {
  type Capability,
  effectiveCostTier,
  type ProviderModel,
  qualifiedId,
} from "./model.js";
import { type ModelList, readModelList, writeModelList } from "./modelLists.js";

export type { Provider } from "../providers/types.js";
export type {
  Capability,
  CostTier,
  ModelPrice,
  ProviderModel,
  UsageCounts,
} from "./model.js";
export {
  effectiveCostTier,
  estimateCost,
  priceLabel,
  qualifiedId,
} from "./model.js";

// A pluggable connector entry: how to tell if it's connected (creds present),
// what connects it, what identifies the account (a saved model list is dropped
// when it changes; only a hash of it is kept), and how to build an instance.
// Adding a provider = pushing a factory here (or via registerProviderFactory) —
// never per-model hardcoding.
interface ProviderFactory {
  id: string;
  isConnected: () => boolean;
  connectWith?: string;
  account?: () => string;
  create: () => Provider;
}

const FACTORIES: ProviderFactory[] = [
  {
    id: "gemini",
    isConnected: geminiConfigured,
    connectWith: "GEMINI_API_KEY",
    account: requireGeminiKey,
    create: () => new GoogleProvider("gemini", "gemini"),
  },
  {
    id: "vertex",
    isConnected: vertexConfigured,
    connectWith: "GCP_PROJECT_ID",
    account: () => JSON.stringify(requireVertexConfig()),
    create: () => new GoogleProvider("vertex", "vertex"),
  },
  {
    id: "openai",
    isConnected: openaiConfigured,
    connectWith: "OPENAI_API_KEY",
    account: () => `${requireOpenAIKey()} ${openaiBaseUrl()}`,
    create: () => new OpenAIProvider(),
  },
];

// Phase 2+ connectors (e.g. OpenRouter) register themselves through this.
export function registerProviderFactory(factory: ProviderFactory): void {
  const existing = FACTORIES.findIndex((f) => f.id === factory.id);
  if (existing >= 0) FACTORIES[existing] = factory;
  else FACTORIES.push(factory);
}

// Providers whose credentials are configured — the routing candidates. The
// genuinely-ambiguous case (a model served by 2+ of these) is what Q1 governs.
export function connectedProviders(): Provider[] {
  return FACTORIES.filter((f) => f.isConnected()).map((f) => f.create());
}

export interface ProviderStatus {
  id: string;
  connected: boolean;
  connect_with?: string; // the setting that connects it
}

export function providerStatus(): ProviderStatus[] {
  return FACTORIES.map((f) =>
    f.isConnected()
      ? { id: f.id, connected: true }
      : { id: f.id, connected: false, connect_with: f.connectWith },
  );
}

// Build any known provider by id regardless of whether it's connected, so a
// provider-qualified id still routes (and fails with a clear creds error at
// call time) even when that provider isn't the configured default.
function providerInstance(id: string): Provider | undefined {
  return FACTORIES.find((f) => f.id === id)?.create();
}

// The default provider id (which provider supplies the default model when none
// is named). Precedence: MULTIMODAL_DEFAULT_PROVIDER (any known provider) →
// the configured Google backend if connected → the first connected provider →
// the Google backend. Provider-neutral, so an OpenAI/other-only deployment can
// be the default without touching Google.
export function defaultProviderId(): string {
  const configured = process.env.MULTIMODAL_DEFAULT_PROVIDER;
  if (configured && FACTORIES.some((f) => f.id === configured))
    return configured;
  const backend = defaultBackend();
  if (FACTORIES.some((f) => f.id === backend && f.isConnected()))
    return backend;
  return FACTORIES.find((f) => f.isConnected())?.id ?? backend;
}

const knownProviderIds = (): string[] => FACTORIES.map((f) => f.id);

// --- The models on offer ----------------------------------------------------

const FRESH_MS = 24 * 60 * 60_000; // an older list is used, and renewed behind it
const RECENT_MS = 60_000; // how soon a provider is asked again

const _lists = new Map<string, ModelList>();
const _failedAt = new Map<string, number>();
const _asking = new Map<string, Promise<ModelList | undefined>>();

// Test seam: forget what this process knows (saved lists stay).
export function clearModelCache(): void {
  _lists.clear();
  _failedAt.clear();
  _asking.clear();
}

function accountOf(providerId: string): string | undefined {
  try {
    const account = FACTORIES.find((f) => f.id === providerId)?.account?.();
    return createHash("sha256")
      .update(`multimodal-mcp models ${account ?? ""}`)
      .digest("hex")
      .slice(0, 16);
  } catch {
    return undefined; // no credentials
  }
}

const ageOf = (list: ModelList): number => {
  const age = Date.now() - list.at;
  return age >= 0 ? age : Number.POSITIVE_INFINITY; // the clock was set back
};

// The newest list any session has for these credentials.
function knownList(providerId: string): ModelList | undefined {
  const account = accountOf(providerId);
  let list = _lists.get(providerId);
  if (list?.account !== account) list = undefined;
  if (!list || ageOf(list) > RECENT_MS) {
    const saved = readModelList(providerId);
    if (saved && saved.account === account && (!list || saved.at > list.at)) {
      list = saved;
      _lists.set(providerId, saved);
    }
  }
  return list;
}

// Asks the provider, once however many callers wait. Undefined when it can't be
// asked; then nothing is saved, so a stand-in never passes for its answer.
function askForModels(p: Provider): Promise<ModelList | undefined> {
  const running = _asking.get(p.id);
  if (running) return running;
  const asking = (async () => {
    try {
      const account = accountOf(p.id);
      const models = await p.discoverModels();
      if (models.length === 0) throw new Error("empty model list");
      if (account === undefined) return undefined;
      const list = { account, at: Date.now(), models };
      _lists.set(p.id, list);
      _failedAt.delete(p.id);
      writeModelList(p.id, list);
      return list;
    } catch {
      _failedAt.set(p.id, Date.now());
      return undefined;
    } finally {
      _asking.delete(p.id);
    }
  })();
  _asking.set(p.id, asking);
  return asking;
}

// `maxAgeMs`: wait for a new list when the known one is older. Without it any
// known list will do.
async function modelsForProvider(
  p: Provider,
  maxAgeMs = Number.POSITIVE_INFINITY,
): Promise<ProviderModel[]> {
  if (isOffline()) return p.bundledModels();
  let list = knownList(p.id);
  const justFailed =
    maxAgeMs > 0 && Date.now() - (_failedAt.get(p.id) ?? 0) < RECENT_MS;
  if (!justFailed) {
    if (!list || ageOf(list) >= maxAgeMs) {
      list = (await askForModels(p)) ?? list;
    } else if (ageOf(list) > FRESH_MS) {
      void askForModels(p);
    }
  }
  return list?.models.map((m) => p.describeModel(m)) ?? p.bundledModels();
}

export interface ListFilter {
  capability?: Capability;
  provider?: string;
  includePaid?: boolean;
  refresh?: boolean; // ask the providers now instead of using the saved lists
}

// Merge live models across connected providers, filtered. The calling LLM reads
// the returned cards (description + price + capabilities) to choose.
export async function listModels(
  filter: ListFilter = {},
): Promise<ProviderModel[]> {
  const providers = connectedProviders();
  const scoped = filter.provider
    ? providers.filter((p) => p.id === filter.provider)
    : providers;
  const lists = await Promise.all(
    scoped.map((p) => modelsForProvider(p, filter.refresh ? 0 : undefined)),
  );
  return lists.flat().filter((m) => {
    if (filter.capability && !m.capabilities.includes(filter.capability)) {
      return false;
    }
    if (filter.includePaid === false && m.costTier === "paid") return false;
    return true;
  });
}

// The model a call gets for a capability when it names none.
export async function defaultFor(
  capability: Capability,
  provider?: string,
): Promise<ProviderModel | undefined> {
  const selected = await selectModel({ capability, provider });
  return "error" in selected ? undefined : selected.model;
}

// --- Routing / model selection (Q1: error-and-list on ambiguity) ------------

export interface Selection {
  provider: Provider;
  model: ProviderModel;
}

// Split "provider:nativeId" only when the prefix is a known provider id;
// otherwise treat the whole string as a native id (Gemini ids have no colon,
// OpenRouter ids use a slash).
function splitQualified(id: string): { providerId?: string; nativeId: string } {
  const idx = id.indexOf(":");
  if (idx > 0) {
    const prefix = id.slice(0, idx);
    if (knownProviderIds().includes(prefix)) {
      return { providerId: prefix, nativeId: id.slice(idx + 1) };
    }
  }
  return { nativeId: id };
}

// A model id the provider doesn't list: use what the provider knows about it,
// or pass it through for the API to validate. In that case the cost is unknown,
// so paid generation stays gated.
function unlistedModel(provider: Provider, id: string): ProviderModel {
  return (
    provider.knownModel?.(id) ?? {
      id,
      provider: provider.id,
      displayName: id,
      capabilities: [],
    }
  );
}

function pickCapable(
  models: ProviderModel[],
  capability: Capability,
  includePaid: boolean,
): ProviderModel | undefined {
  const capable = models.filter((m) => m.capabilities.includes(capability));
  const nonPaid = capable.find((m) => effectiveCostTier(m) !== "paid");
  if (nonPaid) return nonPaid;
  return includePaid ? capable[0] : undefined;
}

export interface SelectArgs {
  model?: string;
  provider?: string;
  capability: Capability;
}

// Resolve a tool call to a concrete (provider, model). Returns an error string
// (never throws) for the cases the caller must surface: unknown provider, an
// ambiguous unqualified id, or no provider configured.
export async function selectModel(
  args: SelectArgs,
): Promise<Selection | { error: string }> {
  const providers = connectedProviders();

  if (args.model) return selectNamed(args.model, args.provider, providers);

  // No model named → curated default for the capability. An explicit provider
  // arg is honored as-is (even if unconnected, so its creds error surfaces);
  // otherwise prefer a connected provider over the buildable default so the
  // default still works when a non-default provider is the only one connected.
  const preferred = args.provider
    ? (providers.find((p) => p.id === args.provider) ??
      providerInstance(args.provider))
    : (providers.find((p) => p.id === defaultProviderId()) ??
      providers[0] ??
      providerInstance(defaultProviderId()));
  if (!preferred) {
    return args.provider
      ? {
          error: `Unknown provider "${args.provider}". Known providers: ${knownProviderIds().join(", ")}.`,
        }
      : { error: noProvidersError() };
  }
  for (const p of [
    preferred,
    ...providers.filter((x) => x.id !== preferred.id),
  ]) {
    const models = await modelsForProvider(p);
    const model =
      p.defaultModel(
        args.capability,
        models.filter((m) => m.capabilities.includes(args.capability)),
      ) ?? pickCapable(models, args.capability, false);
    if (model) return { provider: p, model };
  }
  return {
    error: `No ${args.capability} model available from connected providers (${providerList(providers)}).`,
  };
}

// Who lists a model. An id nobody lists may be newer than the saved lists, so
// the providers are asked once more before it counts as unknown.
async function lookUp(providers: Provider[], id: string): Promise<Selection[]> {
  for (const maxAge of [undefined, RECENT_MS]) {
    const lists = await Promise.all(
      providers.map(async (provider) => {
        const models = await modelsForProvider(provider, maxAge);
        const model = models.find((m) => m.id === id);
        return model ? [{ provider, model }] : [];
      }),
    );
    const found = lists.flat();
    if (found.length > 0) return found;
  }
  return [];
}

async function selectNamed(
  modelArg: string,
  providerArg: string | undefined,
  providers: Provider[],
): Promise<Selection | { error: string }> {
  const { providerId, nativeId } = splitQualified(modelArg);

  // Provider-qualified → deterministic route (works even if not the default).
  if (providerId) {
    const p =
      providers.find((x) => x.id === providerId) ??
      providerInstance(providerId);
    if (!p) {
      return {
        error: `Unknown provider "${providerId}" in model id "${modelArg}". Known providers: ${knownProviderIds().join(", ")}.`,
      };
    }
    const [listed] = await lookUp([p], nativeId);
    return listed ?? { provider: p, model: unlistedModel(p, nativeId) };
  }

  // Unqualified + explicit provider arg → scope to that provider.
  if (providerArg) {
    const p =
      providers.find((x) => x.id === providerArg) ??
      providerInstance(providerArg);
    if (!p) {
      return {
        error: `Unknown provider "${providerArg}". Known providers: ${knownProviderIds().join(", ")}.`,
      };
    }
    const [listed] = await lookUp([p], modelArg);
    return listed ?? { provider: p, model: unlistedModel(p, modelArg) };
  }

  if (providers.length === 0) return { error: noProvidersError() };

  // Unqualified, no provider arg → find which connected providers serve it.
  const matches = await lookUp(providers, modelArg);
  if (matches.length === 1) return matches[0] as Selection;
  if (matches.length > 1) {
    const options = matches
      .map((m) => `  - ${m.provider.id}:${modelArg}`)
      .join("\n");
    return {
      error: `Model "${modelArg}" is served by multiple connected providers. Re-call with a provider-qualified id:\n${options}`,
    };
  }

  // Recognized by no provider — route to the default and pass it through.
  const fallback =
    providers.find((p) => p.id === defaultProviderId()) ?? providers[0];
  if (!fallback) return { error: noProvidersError() };
  return { provider: fallback, model: unlistedModel(fallback, modelArg) };
}

// Runs a call to a model. When the provider says the model doesn't exist, its
// list is read again, so the next default is right and the error names it.
export async function callModel<T>(
  { provider, model }: Selection,
  capability: Capability,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const missing =
      (error as { status?: unknown } | null)?.status === 404 ||
      /\b404\b|NOT_FOUND|model_not_found|no longer available|shut down/i.test(
        message,
      );
    const list =
      missing && !isOffline() ? await askForModels(provider) : undefined;
    if (!list || list.models.some((m) => m.id === model.id)) throw error;
    const next = await defaultFor(capability, provider.id);
    throw new Error(
      `${qualifiedId(model)} is not offered to this account${next ? `; use ${qualifiedId(next)}` : ""}. ${message}`,
      { cause: error },
    );
  }
}

function providerList(providers: Provider[]): string {
  return providers.length > 0 ? providers.map((p) => p.id).join(", ") : "none";
}

function noProvidersError(): string {
  return "No providers configured. Set GEMINI_API_KEY (or GCP_PROJECT_ID for Vertex, or OPENAI_API_KEY), or run `multimodal-mcp setup`.";
}
