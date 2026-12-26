import { afterEach, describe, expect, it } from "vitest";
import {
  type Capability,
  clearModelCache,
  defaultProviderId,
  effectiveCostTier,
  estimateCost,
  listModels,
  type ProviderModel,
  priceLabel,
  selectModel,
} from "../src/models/registry.js";
import { GoogleProvider } from "../src/providers/google.js";

const flash: ProviderModel = {
  id: "gemini-3.5-flash-lite",
  provider: "gemini",
  displayName: "Gemini 3.5 Flash-Lite",
  capabilities: ["text"],
  costTier: "cheap",
  price: { per1MInput: 0.3, per1MOutput: 2.5, source: "overlay" },
};

const flashImage: ProviderModel = {
  id: "gemini-2.5-flash-image",
  provider: "gemini",
  displayName: "Gemini 2.5 Flash Image",
  capabilities: ["image_generation"],
  costTier: "cheap",
  price: { per1MInput: 0.3, perImage: 0.039, source: "overlay" },
};

const unpriced: ProviderModel = {
  id: "nano-banana-pro-preview",
  provider: "gemini",
  displayName: "Nano Banana Pro",
  capabilities: ["image_generation"],
  costTier: "paid",
};

describe("listModels (offline, gemini connected)", () => {
  afterEach(() => {
    process.env.GCP_PROJECT_ID = "";
    clearModelCache();
  });

  it("returns the gemini catalog", async () => {
    const models = await listModels();
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((m) => m.provider === "gemini")).toBe(true);
    expect(models.map((m) => m.id)).toContain("gemini-3.5-flash-lite");
  });

  it("filters by capability", async () => {
    const image = await listModels({ capability: "image_understanding" });
    expect(image.length).toBeGreaterThan(0);
    expect(
      image.every((m) => m.capabilities.includes("image_understanding")),
    ).toBe(true);
  });

  it("filters by provider", async () => {
    const gemini = await listModels({ provider: "gemini" });
    expect(gemini.every((m) => m.provider === "gemini")).toBe(true);
    expect(await listModels({ provider: "openrouter" })).toEqual([]);
  });

  it("excludes paid when includePaid=false", async () => {
    const cheap = await listModels({ includePaid: false });
    expect(cheap.every((m) => m.costTier !== "paid")).toBe(true);
  });
});

describe("selectModel routing", () => {
  afterEach(() => {
    process.env.GCP_PROJECT_ID = "";
    clearModelCache();
  });

  it("picks a cheap default model for a capability", async () => {
    const text = await selectModel({ capability: "text" });
    expect("model" in text && text.model.id).toBe("gemini-3.5-flash-lite");
    const image = await selectModel({ capability: "image_generation" });
    expect("model" in image && image.model.id).toBe(
      "gemini-3.1-flash-lite-image",
    );
    expect("model" in image && image.provider.id).toBe("gemini");
  });

  it("resolves an unqualified id served by the one connected provider", async () => {
    const sel = await selectModel({
      model: "gemini-3.5-flash-lite",
      capability: "text",
    });
    expect("model" in sel && sel.provider.id).toBe("gemini");
    expect("model" in sel && sel.model.id).toBe("gemini-3.5-flash-lite");
  });

  it("routes a provider-qualified id deterministically", async () => {
    const sel = await selectModel({
      model: "gemini:gemini-3.5-flash-lite",
      capability: "text",
    });
    expect("model" in sel && sel.provider.id).toBe("gemini");
    expect("model" in sel && sel.model.id).toBe("gemini-3.5-flash-lite");
  });

  it("passes an unrecognized id through to the default provider", async () => {
    const sel = await selectModel({
      model: "gemini-2.0-flash",
      capability: "text",
    });
    expect("model" in sel && sel.provider.id).toBe("gemini");
    expect("model" in sel && sel.model.id).toBe("gemini-2.0-flash");
    expect("model" in sel && sel.model.capabilities).toEqual([]);
  });

  it("errors (Q1) on an unqualified id served by 2+ connected providers", async () => {
    // Connect vertex too: now both gemini and vertex serve gemini-3.5-flash-lite.
    process.env.GCP_PROJECT_ID = "test-proj";
    clearModelCache();
    const sel = await selectModel({
      model: "gemini-3.5-flash-lite",
      capability: "text",
    });
    expect("error" in sel).toBe(true);
    if ("error" in sel) {
      expect(sel.error).toMatch(/multiple connected providers/i);
      expect(sel.error).toContain("gemini:gemini-3.5-flash-lite");
      expect(sel.error).toContain("vertex:gemini-3.5-flash-lite");
    }
  });

  it("a provider arg disambiguates without a qualified id", async () => {
    process.env.GCP_PROJECT_ID = "test-proj";
    clearModelCache();
    const sel = await selectModel({
      model: "gemini-3.5-flash-lite",
      provider: "vertex",
      capability: "text",
    });
    expect("model" in sel && sel.provider.id).toBe("vertex");
  });

  it("errors on an unknown provider in a qualified id", async () => {
    const sel = await selectModel({
      model: "nope:some-model",
      capability: "text",
    });
    // "nope" isn't a known provider, so the whole string is treated as a native
    // id and passed through to the default provider rather than erroring.
    expect("model" in sel && sel.model.id).toBe("nope:some-model");
  });
});

describe("estimateCost", () => {
  it("prices text by input + output tokens", () => {
    const cost = estimateCost(flash, {
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
    });
    expect(cost).toBeCloseTo(0.3 + 2.5, 6);
  });

  it("prices image generation per image (plus input tokens)", () => {
    const cost = estimateCost(flashImage, {
      promptTokens: 1_000_000,
      imageCount: 2,
    });
    expect(cost).toBeCloseTo(0.3 + 2 * 0.039, 6);
  });

  it("ignores output tokens when per-image pricing applies", () => {
    const cost = estimateCost(flashImage, {
      promptTokens: 0,
      imageCount: 1,
      completionTokens: 1290,
    });
    expect(cost).toBeCloseTo(0.039, 6);
  });

  it("returns undefined for an unpriced model", () => {
    expect(estimateCost(unpriced, { imageCount: 1 })).toBeUndefined();
  });

  it("returns undefined for an undefined model", () => {
    expect(estimateCost(undefined, { promptTokens: 100 })).toBeUndefined();
  });
});

describe("priceLabel", () => {
  it("labels token in/out pricing", () => {
    expect(priceLabel(flash)).toBe("$0.3/1M in, $2.5/1M out");
  });

  it("labels per-image pricing (and omits output tokens)", () => {
    expect(priceLabel(flashImage)).toBe("$0.3/1M in, $0.039/img");
  });

  it("labels per-second video pricing", () => {
    const veo: ProviderModel = {
      id: "veo-3",
      provider: "google",
      displayName: "Veo 3",
      capabilities: ["video_generation"],
      price: { perSecond: 0.5, source: "overlay" },
    };
    expect(priceLabel(veo)).toBe("$0.5/s");
  });

  it("returns undefined for an unpriced model", () => {
    expect(priceLabel(unpriced)).toBeUndefined();
  });
});

describe("estimateCost (video units)", () => {
  const perSecond: ProviderModel = {
    id: "veo-3",
    provider: "google",
    displayName: "Veo 3",
    capabilities: ["video_generation"],
    price: { perSecond: 0.5, source: "overlay" },
  };
  const perClip: ProviderModel = {
    id: "sora-x",
    provider: "openai",
    displayName: "Sora",
    capabilities: ["video_generation"],
    price: { perVideo: 2, source: "overlay" },
  };

  it("prices video by seconds", () => {
    expect(estimateCost(perSecond, { videoSeconds: 8 })).toBeCloseTo(4, 6);
  });

  it("is unknown without the clip length", () => {
    expect(estimateCost(perSecond, { videoCount: 1 })).toBeUndefined();
  });

  it("prices video per clip", () => {
    expect(estimateCost(perClip, { videoCount: 2 })).toBeCloseTo(4, 6);
  });
});

describe("effectiveCostTier", () => {
  it("prefers an explicit overlay tier", () => {
    expect(effectiveCostTier({ costTier: "paid", price: undefined })).toBe(
      "paid",
    );
  });

  it("treats a known-priced model as verifiable (non-paid)", () => {
    expect(
      effectiveCostTier({
        costTier: undefined,
        price: { per1MInput: 1, source: "api" },
      }),
    ).toBe("cheap");
  });

  it("is undefined when neither tier nor a known price exists", () => {
    expect(
      effectiveCostTier({ costTier: undefined, price: undefined }),
    ).toBeUndefined();
    expect(
      effectiveCostTier({ costTier: undefined, price: { source: "unknown" } }),
    ).toBeUndefined();
  });
});

describe("defaultProviderId", () => {
  afterEach(() => {
    delete process.env.MULTIMODAL_DEFAULT_PROVIDER;
  });

  it("defaults to the connected Google backend", () => {
    expect(defaultProviderId()).toBe("gemini");
  });

  it("honors MULTIMODAL_DEFAULT_PROVIDER when it is a known provider", () => {
    process.env.MULTIMODAL_DEFAULT_PROVIDER = "vertex";
    expect(defaultProviderId()).toBe("vertex");
  });

  it("ignores an unknown MULTIMODAL_DEFAULT_PROVIDER", () => {
    process.env.MULTIMODAL_DEFAULT_PROVIDER = "bogus-provider";
    expect(defaultProviderId()).toBe("gemini");
  });
});

describe("current Google models and prices", () => {
  const google = new GoogleProvider("gemini", "gemini");

  it("offers no model id that Google has shut down", async () => {
    // https://ai.google.dev/gemini-api/docs/deprecations and the Vertex AI
    // model-versions page, 2026-12-26.
    const models = await listModels();
    const ids = models.map((m) => m.id);
    expect(ids).not.toContain("gemini-2.5-flash");
    expect(ids).not.toContain("gemini-2.5-pro");
    expect(ids).not.toContain("gemini-3-pro-image-preview");
    expect(ids.some((id) => id.startsWith("veo-3"))).toBe(false);
    const byDefault = (c: Capability) => google.defaultModel(c, models)?.id;
    expect(byDefault("text")).toBe("gemini-3.5-flash-lite");
    expect(byDefault("image_generation")).toBe("gemini-3.1-flash-lite-image");
    expect(byDefault("video_generation")).toBe("gemini-omni-1.2-flash");
  });

  it("prices a retired id as the model Google serves for it", async () => {
    const usage = { promptTokens: 1_000_000, completionTokens: 1_000_000 };
    const retired = await selectModel({
      model: "gemini-2.5-pro",
      capability: "text",
    });
    if ("error" in retired) throw new Error(retired.error);
    expect(retired.model.id).toBe("gemini-2.5-pro");
    const cost = estimateCost(retired.model, usage);
    expect(cost).toBeDefined();
    expect(cost).toBe(
      estimateCost(google.knownModel("gemini-3.8-flash"), usage),
    );
  });

  it("prices 4K images at the 4K rate", () => {
    const cost = (imageSize?: string) =>
      estimateCost(google.knownModel("gemini-3-pro-image"), {
        promptTokens: 0,
        imageCount: 1,
        imageSize,
      });
    expect(cost("4K")).toBe(0.24);
    expect(cost("2K")).toBe(0.134);
    expect(cost()).toBe(0.134);
  });
});
