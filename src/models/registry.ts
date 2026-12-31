import { createHash } from "node:crypto";
import {
  defaultBackend,
  geminiConfigured,
  isOffline,
  openaiBaseUrl,
  openaiConfigured,
  openrouterConfigured,
  requireGeminiKey,
  requireOpenAIKey,
  requireOpenRouterKey,
  requireVertexConfig,
  vertexConfigured,
} from "../lib/env.js";
import { errorMessage } from "../lib/errors.js";
import { GoogleProvider } from "../providers/google.js";
import { OpenAIProvider } from "../providers/openai.js";
import { OpenRouterProvider } from "../providers/openrouter.js";
import type { Provider } from "../providers/types.js";
import { type Capability, type ProviderModel, qualifiedId } from "./model.js";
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
  estimateCost,
  mayBePaid,
  priceLabel,
  qualifiedId,
} from "./model.js";

// A pluggable connector entry: how to tell if it's connected (creds present),
// what connects it, what identifies the account (a saved model list is dropped
// when it changes; only a hash of it is kept), and how to build an instance.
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
  {
    id: "openrouter",
    isConnected: openrouterConfigured,
    connectWith: "OPENROUTER_API_KEY",
    account: requireOpenRouterKey,
    create: () => new OpenRouterProvider(),
  },
];

export function registerProviderFactory(factory: ProviderFactory): void {
  const existing = FACTORIES.findIndex((f) => f.id === factory.id);
  if (existing >= 0) FACTORIES[existing] = factory;
  else FACTORIES.push(factory);
}

export function connectedProviders(): Provider[] {
  return FACTORIES.filter((f) => f.isConnected()).map((f) => f.create());
}

export interface ProviderStatus {
  id: string;
  connected: boolean;
  connect_with?: string;
}

export function providerStatus(): ProviderStatus[] {
  return FACTORIES.map((f) =>
    f.isConnected()
      ? { id: f.id, connected: true }
      : { id: f.id, connected: false, connect_with: f.connectWith },
  );
}

function providerInstance(id: string): Provider | undefined {
  return FACTORIES.find((f) => f.id === id)?.create();
}

export async function validateProvider(id: string): Promise<void> {
  const provider = providerInstance(id);
  if (!provider) throw new Error(unknownProviderError(id));
  await provider.validate();
}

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

const RENEW_AFTER_MS = 24 * 60 * 60_000;
const MIN_ASK_INTERVAL_MS = 60_000;

const _lists = new Map<string, ModelList>();
const _failedAt = new Map<string, number>();
const _asking = new Map<string, Promise<ModelList | undefined>>();

export function forgetModelsInMemory(): void {
  _lists.clear();
  _failedAt.clear();
  _asking.clear();
}

function accountFingerprint(providerId: string): string | undefined {
  try {
    const account = FACTORIES.find((f) => f.id === providerId)?.account?.();
    return createHash("sha256")
      .update(`multimodal-mcp models ${account ?? ""}`)
      .digest("hex")
      .slice(0, 16);
  } catch {
    return undefined;
  }
}

const ageOf = (list: ModelList): number => {
  const age = Date.now() - list.at;
  const clockWasSetBack = age < 0;
  return clockWasSetBack ? Number.POSITIVE_INFINITY : age;
};

function knownList(providerId: string): ModelList | undefined {
  const account = accountFingerprint(providerId);
  let list = _lists.get(providerId);
  if (list?.account !== account) list = undefined;
  if (!list || ageOf(list) > MIN_ASK_INTERVAL_MS) {
    const saved = readModelList(providerId);
    if (saved && saved.account === account && (!list || saved.at > list.at)) {
      list = saved;
      _lists.set(providerId, saved);
    }
  }
  return list;
}

function askForModels(p: Provider): Promise<ModelList | undefined> {
  const running = _asking.get(p.id);
  if (running) return running;
  const asking = (async () => {
    try {
      const account = accountFingerprint(p.id);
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

async function modelsForProvider(
  p: Provider,
  maxAgeMs = Number.POSITIVE_INFINITY,
): Promise<ProviderModel[]> {
  if (isOffline()) return p.bundledModels();
  let list = knownList(p.id);
  const justFailed =
    maxAgeMs > 0 &&
    Date.now() - (_failedAt.get(p.id) ?? 0) < MIN_ASK_INTERVAL_MS;
  if (!justFailed) {
    if (!list || ageOf(list) >= maxAgeMs) {
      list = (await askForModels(p)) ?? list;
    } else if (ageOf(list) > RENEW_AFTER_MS) {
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

export async function defaultFor(
  capability: Capability,
  provider?: string,
): Promise<ProviderModel | undefined> {
  const selected = await selectModel({ capability, provider });
  return "error" in selected ? undefined : selected.model;
}

export interface Selection {
  provider: Provider;
  model: ProviderModel;
}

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

function unlisted(
  provider: Provider,
  id: string,
): Selection | { error: string } {
  const refusal = provider.refusalFor?.(id);
  if (refusal) return { error: refusal };
  const model = provider.knownModel?.(id) ?? {
    id,
    provider: provider.id,
    displayName: id,
    capabilities: [],
  };
  return { provider, model };
}

function pickCapable(
  models: ProviderModel[],
  capability: Capability,
  includePaid: boolean,
): ProviderModel | undefined {
  const capable = models.filter((m) => m.capabilities.includes(capability));
  const nonPaid = capable.find((m) => m.costTier !== "paid");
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

  const preferred = args.provider
    ? (providers.find((p) => p.id === args.provider) ??
      providerInstance(args.provider))
    : (providers.find((p) => p.id === defaultProviderId()) ??
      providers[0] ??
      providerInstance(defaultProviderId()));
  if (!preferred) {
    return {
      error: args.provider
        ? unknownProviderError(args.provider)
        : noProvidersError(),
    };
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

async function lookUp(providers: Provider[], id: string): Promise<Selection[]> {
  for (const maxAge of [undefined, MIN_ASK_INTERVAL_MS]) {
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
  const { providerId = providerArg, nativeId } = splitQualified(modelArg);
  if (providerId) {
    const p =
      providers.find((x) => x.id === providerId) ??
      providerInstance(providerId);
    if (!p) return { error: unknownProviderError(providerId) };
    const [listed] = await lookUp([p], nativeId);
    return listed ?? unlisted(p, nativeId);
  }

  if (providers.length === 0) return { error: noProvidersError() };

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

  const fallback =
    providers.find((p) => p.id === defaultProviderId()) ?? providers[0];
  if (!fallback) return { error: noProvidersError() };
  return unlisted(fallback, modelArg);
}

export async function callModel<T>(
  { provider, model }: Selection,
  capability: Capability,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const message = errorMessage(error);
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

function unknownProviderError(id: string): string {
  return `Unknown provider "${id}". Known providers: ${knownProviderIds().join(", ")}.`;
}

function noProvidersError(): string {
  return "No providers configured. Set GEMINI_API_KEY (or GCP_PROJECT_ID for Vertex, OPENAI_API_KEY, or OPENROUTER_API_KEY), or run `multimodal-mcp setup`.";
}
