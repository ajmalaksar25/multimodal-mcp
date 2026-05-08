import { describe, expect, it } from "vitest";
import {
  defaultModelFor,
  findModel,
  listModels,
  MODELS,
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
    expect(findModel("gemini-2.5-flash")?.id).toBe("gemini-2.5-flash");
    expect(findModel("does-not-exist")).toBeUndefined();
  });

  it("defaults to a non-paid text-capable model", () => {
    const def = defaultModelFor("text");
    expect(def).toBeDefined();
    expect(def?.capabilities).toContain("text");
    expect(def?.costTier).not.toBe("paid");
  });
});
