export type Capability =
  | "text"
  | "image_understanding"
  | "video_understanding"
  | "image_generation"
  | "video_generation"
  | "audio_understanding"
  | "embedding";

export type Provider = "gemini" | "vertex" | "openrouter";

export type CostTier = "free" | "cheap" | "paid";

export interface ModelEntry {
  id: string;
  provider: Provider;
  displayName: string;
  capabilities: Capability[];
  costTier: CostTier;
  contextWindow?: number;
  notes?: string;
}

export const MODELS: ModelEntry[] = [
  {
    id: "gemini-2.5-flash",
    provider: "gemini",
    displayName: "Gemini 2.5 Flash",
    capabilities: [
      "text",
      "image_understanding",
      "video_understanding",
      "audio_understanding",
    ],
    costTier: "cheap",
    contextWindow: 1_000_000,
    notes: "Fast, cheap multimodal default.",
  },
  {
    id: "gemini-2.5-pro",
    provider: "gemini",
    displayName: "Gemini 2.5 Pro",
    capabilities: [
      "text",
      "image_understanding",
      "video_understanding",
      "audio_understanding",
    ],
    costTier: "paid",
    contextWindow: 2_000_000,
    notes: "Higher quality reasoning, longer context.",
  },
  {
    id: "gemini-2.0-flash",
    provider: "gemini",
    displayName: "Gemini 2.0 Flash",
    capabilities: [
      "text",
      "image_understanding",
      "video_understanding",
      "audio_understanding",
    ],
    costTier: "cheap",
    contextWindow: 1_000_000,
    notes: "Stable fast Gemini; fallback if 2.5 unavailable.",
  },
];

export interface ListFilter {
  capability?: Capability;
  provider?: Provider;
  includePaid?: boolean;
}

export function listModels(filter: ListFilter = {}): ModelEntry[] {
  return MODELS.filter((m) => {
    if (filter.capability && !m.capabilities.includes(filter.capability)) {
      return false;
    }
    if (filter.provider && m.provider !== filter.provider) {
      return false;
    }
    if (filter.includePaid === false && m.costTier === "paid") {
      return false;
    }
    return true;
  });
}

export function findModel(id: string): ModelEntry | undefined {
  return MODELS.find((m) => m.id === id);
}

export function defaultModelFor(
  capability: Capability,
  includePaid = false,
): ModelEntry | undefined {
  const cheapMatch = listModels({ capability }).find(
    (m) => m.costTier !== "paid",
  );
  if (cheapMatch) return cheapMatch;
  if (includePaid) return listModels({ capability })[0];
  return undefined;
}
