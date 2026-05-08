import { describe, expect, it } from "vitest";
import { handleListModels } from "../src/tools/listModels.js";

describe("list_models tool", () => {
  it("returns json content with model count", () => {
    const result = handleListModels({});
    expect(result.content[0]?.type).toBe("text");
    const payload = JSON.parse(result.content[0]?.text ?? "{}");
    expect(payload.count).toBeGreaterThan(0);
    expect(Array.isArray(payload.models)).toBe(true);
  });

  it("respects capability filter", () => {
    const result = handleListModels({ capability: "video_understanding" });
    const payload = JSON.parse(result.content[0]?.text ?? "{}");
    expect(
      payload.models.every((m: { capabilities: string[] }) =>
        m.capabilities.includes("video_understanding"),
      ),
    ).toBe(true);
  });

  it("respects provider filter", () => {
    const result = handleListModels({ provider: "gemini" });
    const payload = JSON.parse(result.content[0]?.text ?? "{}");
    expect(
      payload.models.every((m: { provider: string }) => m.provider === "gemini"),
    ).toBe(true);
  });
});
