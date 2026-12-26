import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearModelCache,
  type Provider,
  registerProviderFactory,
} from "../src/models/registry.js";
import { handleListModels } from "../src/tools/listModels.js";

const list = async (args: Parameters<typeof handleListModels>[0]) => {
  const result = await handleListModels(args);
  expect(result).not.toHaveProperty("isError");
  const payload = JSON.parse(result.content[0]?.text ?? "{}");
  expect(payload).toEqual(
    JSON.parse(
      JSON.stringify(
        "structuredContent" in result ? result.structuredContent : null,
      ),
    ),
  );
  return payload;
};

describe("list_models tool", () => {
  it("gives an overview: providers, and each tool's default", async () => {
    const { providers, tools, models } = await list({});
    expect(models).toBeUndefined();
    expect(providers).toContainEqual({ id: "gemini", connected: true });
    expect(providers).toContainEqual({
      id: "openai",
      connected: false,
      connect_with: "OPENAI_API_KEY",
    });
    expect(tools).toContainEqual({
      tool: "generate_video",
      capability: "video_generation",
      default_model: "gemini:gemini-omni-1.2-flash",
      models: 1,
    });
  });

  it("lists a capability's models, default first, with what they cost", async () => {
    const { models, count } = await list({ capability: "image_generation" });
    expect(count).toBe(models.length);
    expect(models[0]).toMatchObject({
      id: "gemini:gemini-3.1-flash-lite-image",
      default: true,
      price: "$0.25/1M in, $0.0336/img",
    });
    expect(models[0].confirm_paid).toBeUndefined();
    const pro = models.find(
      (m: { id: string }) => m.id === "gemini:gemini-3-pro-image",
    );
    expect(pro.confirm_paid).toBe(true);
    expect(pro.default).toBeUndefined();
  });

  it("finds models by words in any order", async () => {
    const { models } = await list({ query: "lite FLASH image" });
    expect(models.map((m: { id: string }) => m.id)).toEqual([
      "gemini:gemini-3.1-flash-lite-image",
    ]);
    expect(models[0].capabilities).toEqual(["image_generation"]);
  });

  it("covers one provider when asked", async () => {
    const { providers, tools } = await list({ provider: "vertex" });
    expect(providers.map((p: { id: string }) => p.id)).toEqual(["vertex"]);
    expect(tools).toEqual([]); // not connected
  });

  describe("with dated copies of a model", () => {
    const factory = (connected: boolean) => ({
      id: "dated",
      isConnected: () => connected,
      create: () =>
        ({
          id: "dated",
          bundledModels: () =>
            ["m-1", "m-1-2026-10-01", "n-2-2026-11-05"].map((id) => ({
              id,
              provider: "dated",
              displayName: id,
              capabilities: ["text" as const],
            })),
          defaultModel: () => undefined,
        }) as unknown as Provider,
    });
    beforeEach(() => registerProviderFactory(factory(true)));
    afterEach(() => {
      registerProviderFactory(factory(false));
      clearModelCache();
    });

    it("leaves out copies of a listed model, unless searched for", async () => {
      const ids = async (args: object) =>
        (await list({ provider: "dated", ...args })).models.map(
          (m: { id: string }) => m.id,
        );
      expect(await ids({ capability: "text" })).toEqual([
        "dated:m-1",
        "dated:n-2-2026-11-05",
      ]);
      expect(await ids({ query: "m-1" })).toContain("dated:m-1-2026-10-01");
    });
  });
});
