import {
  geminiConfigured,
  openaiConfigured,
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
} from "./model.js";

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

// A pluggable connector entry: how to tell if it's connected (creds present)
// and how to build an instance. Adding a provider = pushing a factory here (or
// via registerProviderFactory) — never per-model hardcoding.
interface ProviderFactory {
  id: string;
  isConnected: () => boolean;
  create: () => Provider;
}

const FACTORIES: ProviderFactory[] = [
  {
    id: "gemini",
    isConnected: geminiConfigured,
    create: () => new GoogleProvider("gemini", "gemini"),
  },
  {
    id: "vertex",
    isConnected: vertexConfigured,
    create: () => new GoogleProvider("vertex", "vertex"),
  },
  {
    id: "openai",
    isConnected: openaiConfigured,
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

// --- Live model aggregation (briefly cached) --------------------------------

interface CacheEntry {
  at: number;
  models: ProviderModel[];
}
const CACHE_TTL_MS = 60_000;
const _cache = new Map<string, CacheEntry>();

// Test seam: drop cached discovery so the next list/route refetches.
export function clearModelCache(): void {
  _cache.clear();
}

async function modelsForProvider(p: Provider): Promise<ProviderModel[]> {
  const hit = _cache.get(p.id);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.models;
  // The provider itself falls back to a static seed on failure, so this never
  // throws for transient discovery problems.
  const models = await p.listModels();
  _cache.set(p.id, { at: Date.now(), models });
  return models;
}

export interface ListFilter {
  capability?: Capability;
  provider?: string;
  includePaid?: boolean;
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
  const lists = await Promise.all(scoped.map((p) => modelsForProvider(p)));
  return lists.flat().filter((m) => {
    if (filter.capability && !m.capabilities.includes(filter.capability)) {
      return false;
    }
    if (filter.includePaid === false && m.costTier === "paid") return false;
    return true;
  });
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
    const defId = p.defaultModelId(args.capability);
    const model =
      (defId && models.find((m) => m.id === defId)) ??
      pickCapable(models, args.capability, false);
    if (model) return { provider: p, model };
  }
  return {
    error: `No ${args.capability} model available from connected providers (${providerList(providers)}).`,
  };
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
    const models = await modelsForProvider(p);
    const model =
      models.find((m) => m.id === nativeId) ?? unlistedModel(p, nativeId);
    return { provider: p, model };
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
    const models = await modelsForProvider(p);
    const model =
      models.find((m) => m.id === modelArg) ?? unlistedModel(p, modelArg);
    return { provider: p, model };
  }

  if (providers.length === 0) return { error: noProvidersError() };

  // Unqualified, no provider arg → find which connected providers serve it.
  const matches: Selection[] = [];
  for (const p of providers) {
    const model = (await modelsForProvider(p)).find((m) => m.id === modelArg);
    if (model) matches.push({ provider: p, model });
  }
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

function providerList(providers: Provider[]): string {
  return providers.length > 0 ? providers.map((p) => p.id).join(", ") : "none";
}

function noProvidersError(): string {
  return "No providers configured. Set GEMINI_API_KEY (or GCP_PROJECT_ID for Vertex, or OPENAI_API_KEY), or run `multimodal-mcp setup`.";
}
