import { describe, expect, it } from "vitest";
import {
  defaultModelFor,
  estimateCost,
  findModel,
  listModels,
  MODELS,
  priceLabel,
} from "../src/models/registry.js";

describe("model registry", () => {
  it("returns all models with no filter", () => {
    expect(listModels().length).toBe(MODELS.length);
  });

  it("filters by capability", () => {
    const imageModels = listModels({ capability: "image_understanding" });
    expect(imageModels.length).toBeGreaterThan(0);
    expect(
      imageModels.every((m) => m.capabilities.includes("image_understanding")),
    ).toBe(true);
  });

  it("filters by provider", () => {
    const gemini = listModels({ provider: "gemini" });
    expect(gemini.every((m) => m.provider === "gemini")).toBe(true);
  });

  it("excludes paid when includePaid=false", () => {
    const cheap = listModels({ includePaid: false });
    expect(cheap.every((m) => m.costTier !== "paid")).toBe(true);
  });

  it("finds a model by id", () => {
    expect(findModel("gemini-3.8-flash")?.id).toBe("gemini-3.8-flash");
    expect(findModel("does-not-exist")).toBeUndefined();
  });

  it("defaults to a non-paid text-capable model", () => {
    const def = defaultModelFor("text");
    expect(def).toBeDefined();
    expect(def?.capabilities).toContain("text");
    expect(def?.costTier).not.toBe("paid");
  });
});

describe("estimateCost", () => {
  it("prices text/analysis by input + output tokens", () => {
    // gemini-3.5-flash-lite: $0.30/1M in, $2.50/1M out
    const cost = estimateCost("gemini-3.5-flash-lite", {
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
    });
    expect(cost).toBeCloseTo(0.3 + 2.5, 6);
  });

  it("prices image generation per image (plus input tokens)", () => {
    // gemini-2.5-flash-image: $0.30/1M in, $0.039/image
    const cost = estimateCost("gemini-2.5-flash-image", {
      promptTokens: 1_000_000,
      imageCount: 2,
    });
    expect(cost).toBeCloseTo(0.3 + 2 * 0.039, 6);
  });

  it("ignores output tokens when per-image pricing applies", () => {
    const withTokens = estimateCost("gemini-2.5-flash-image", {
      promptTokens: 0,
      imageCount: 1,
      completionTokens: 1290,
    });
    expect(withTokens).toBeCloseTo(0.039, 6);
  });

  it("returns undefined for unknown models", () => {
    expect(estimateCost("not-a-model", { promptTokens: 100 })).toBeUndefined();
  });

  it("returns undefined for a registered but unpriced model", () => {
    expect(
      estimateCost("nano-banana-pro-preview", { imageCount: 1 }),
    ).toBeUndefined();
  });
});

describe("priceLabel", () => {
  it("labels token in/out pricing", () => {
    const m = findModel("gemini-3.5-flash-lite");
    expect(m && priceLabel(m)).toBe("$0.3/1M in, $2.5/1M out");
  });

  it("labels per-image pricing (and omits output tokens)", () => {
    const m = findModel("gemini-2.5-flash-image");
    expect(m && priceLabel(m)).toBe("$0.3/1M in, $0.039/img");
  });

  it("returns undefined for an unpriced model", () => {
    const m = findModel("nano-banana-pro-preview");
    expect(m && priceLabel(m)).toBeUndefined();
  });
});

describe("current Google models and prices", () => {
  it("offers no model id that Google has shut down", () => {
    // https://ai.google.dev/gemini-api/docs/deprecations and the Vertex AI
    // model-versions page, 2026-12-26.
    const ids = listModels().map((m) => m.id);
    expect(ids).not.toContain("gemini-2.5-flash");
    expect(ids).not.toContain("gemini-2.5-pro");
    expect(ids).not.toContain("gemini-3-pro-image-preview");
    expect(defaultModelFor("text")?.id).toBe("gemini-3.5-flash-lite");
    expect(defaultModelFor("image_generation")?.id).toBe(
      "gemini-3.1-flash-lite-image",
    );
  });

  it("prices a retired id as the model Google serves for it", () => {
    const usage = { promptTokens: 1_000_000, completionTokens: 1_000_000 };
    expect(estimateCost("gemini-2.5-pro", usage)).toBe(
      estimateCost("gemini-3.8-flash", usage),
    );
  });

  it("prices 4K images at the 4K rate", () => {
    const cost = (imageSize?: string) =>
      estimateCost("gemini-3-pro-image", {
        promptTokens: 0,
        imageCount: 1,
        imageSize,
      });
    expect(cost("4K")).toBe(0.24);
    expect(cost("2K")).toBe(0.134);
    expect(cost()).toBe(0.134);
  });
});
