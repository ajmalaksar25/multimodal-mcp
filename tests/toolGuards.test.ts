import { describe, expect, it } from "vitest";
import type { ProviderModel } from "../src/models/registry.js";
import { assertCapability } from "../src/tools/shared.js";

const videoModel: ProviderModel = {
  id: "veo-3",
  provider: "google",
  displayName: "Veo 3",
  capabilities: ["video_generation"],
};

const imageModel: ProviderModel = {
  id: "gemini-2.5-flash-image",
  provider: "gemini",
  displayName: "Flash Image",
  capabilities: ["image_generation"],
};

const unknownModel: ProviderModel = {
  id: "future-model",
  provider: "gemini",
  displayName: "future-model",
  capabilities: [],
};

describe("assertCapability", () => {
  it("passes a model that has the capability", () => {
    expect(
      assertCapability(imageModel, "image_generation", "generate_image"),
    ).toBeNull();
  });

  it("rejects a model that lacks it, naming the right tool", () => {
    const err = assertCapability(
      videoModel,
      "image_generation",
      "generate_image",
    );
    expect(err?.isError).toBe(true);
    expect(err?.content[0]?.text).toMatch(/generate_video/);
    expect(err?.content[0]?.text).toMatch(/needs image_generation/);
  });

  it("passes an unknown model (empty capabilities) through to the provider", () => {
    expect(
      assertCapability(unknownModel, "image_generation", "generate_image"),
    ).toBeNull();
  });
});
