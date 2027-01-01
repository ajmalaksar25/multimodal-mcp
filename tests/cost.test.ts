import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emit } from "../src/cli.js";
import {
  estimateCost as estimate,
  type UsageCounts,
} from "../src/models/registry.js";
import * as gemini from "../src/providers/gemini.js";
import { GoogleProvider } from "../src/providers/google.js";
import { createServer } from "../src/server.js";
import { handleGenerateText } from "../src/tools/generateText.js";

const M = 1_000_000;

const findModel = (id: string) =>
  new GoogleProvider("gemini", "gemini").knownModel(id);
const estimateCost = (id: string, usage: UsageCounts, location?: string) =>
  estimate(findModel(id), usage, location);

afterEach(() => {
  vi.restoreAllMocks();
  gemini.setClient("gemini", null);
});

describe("price table", () => {
  it("prices Google's current models, so a daily budget can allow them", () => {
    const usage = { promptTokens: M, completionTokens: M };
    expect(estimateCost("gemini-3.8-flash", usage)).toBe(9);
    expect(estimateCost("gemini-3.6-flash", usage)).toBe(9);
    expect(estimateCost("gemini-helium", usage)).toBe(9);
    expect(estimateCost("gemini-4-hydrogen", usage)).toBe(9);
    expect(estimateCost("gemini-4-neon", usage)).toBe(18);
    expect(estimateCost("gemini-4-carbon", usage)).toBe(24);
  });

  it("prices an image by its size when the tokens aren't known yet", () => {
    const image = (imageSize?: string) =>
      estimateCost("gemini-nano-banana-3", {
        promptTokens: 0,
        imageCount: 1,
        imageSize,
      });
    expect(image()).toBe(0.0336);
    expect(image("2K")).toBe(0.0504);
    expect(image("4K")).toBe(0.113);
  });

  it("prices image output tokens at the image rate, the rest as text", () => {
    const usage = {
      promptTokens: 1000,
      completionTokens: 1320,
      imageTokens: 1120,
      imageCount: 1,
    };
    expect(estimateCost("gemini-3-pro-image", usage)).toBe(0.1388);
  });

  it("falls back to the per-image price, plus thinking, without a breakdown", () => {
    const usage = {
      promptTokens: 1000,
      completionTokens: 1220,
      thoughtsTokens: 100,
      imageCount: 1,
    };
    expect(estimateCost("gemini-3-pro-image", usage)).toBe(0.1372);
  });

  it("prices cached input at the cache rate, or says nothing without one", () => {
    const usage = {
      promptTokens: 1000,
      cachedTokens: 400,
      completionTokens: 0,
    };
    expect(estimateCost("gemini-3.5-flash-lite", usage)).toBe(0.000192);
    expect(estimateCost("gemini-3-pro-image", usage)).toBeUndefined();
  });

  it("adds Vertex's regional premium outside the global location", () => {
    const usage = { promptTokens: M, completionTokens: M };
    expect(estimateCost("gemini-3.5-flash-lite", usage, "us-central1")).toBe(
      3.08,
    );
    expect(estimateCost("gemini-3.5-flash-lite", usage, "global")).toBe(2.8);
  });

  it("is unknown when the API gives no counts", () => {
    expect(estimateCost("gemini-3.5-flash-lite", {})).toBeUndefined();
    expect(
      estimateCost("gemini-3.5-flash-lite", { promptTokens: 5 }),
    ).toBeUndefined();
  });
});

function respond(response: object) {
  gemini.setClient("gemini", {
    models: { generateContent: async () => response },
  } as unknown as Awaited<ReturnType<typeof gemini.getClient>>);
}

const answer = {
  text: "hello",
  usageMetadata: {
    promptTokenCount: 1000,
    cachedContentTokenCount: 400,
    candidatesTokenCount: 80,
    thoughtsTokenCount: 20,
    candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 80 }],
  },
};

it("prices an image by its flat rate when the input has no price of its own", () => {
  const model = {
    id: "gpt-image-1",
    provider: "openai",
    displayName: "GPT Image 1",
    capabilities: [],
    price: { perImage: 0.04, source: "overlay" as const },
  };
  const usage = { promptTokens: 10, completionTokens: 200, imageCount: 2 };
  expect(estimate(model, usage)).toBe(0.08);
});

describe("what a call reports", () => {
  it("returns the cost and token counts, leaving the answer as it was", async () => {
    respond(answer);
    const result = await handleGenerateText({ prompt: "hi" });
    expect(result.content[0]?.text).toBe("hello");
    expect(result.content[1]?.text).toContain("cost_usd: 0.000442");
    expect(result.structuredContent).toMatchObject({
      cost_usd: 0.000442,
      usage: {
        promptTokens: 1000,
        completionTokens: 100,
        thoughtsTokens: 20,
        cachedTokens: 400,
      },
    });
  });

  it("says the price is unknown instead of showing a number", async () => {
    respond(answer);
    const result = await handleGenerateText({ prompt: "hi", model: "nope" });
    expect(result.structuredContent).not.toHaveProperty("cost_usd");
    expect(result.structuredContent).toMatchObject({
      cost_note: "price unknown for nope",
    });
    expect(result.content[1]?.text).toContain("price unknown");
  });

  it("reports the cost of a billed call that returned no text", async () => {
    respond({
      candidates: [{ finishReason: "MAX_TOKENS" }],
      usageMetadata: { promptTokenCount: 1000, totalTokenCount: 1000 },
    });
    const result = await handleGenerateText({ prompt: "hi" });
    expect(result.isError).toBe(true);
    expect(result.content[1]?.text).toContain("cost_usd: 0.0003");
  });

  it("passes the MCP client's output validation", async () => {
    respond(answer);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer().connect(a);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(b);
    await client.listTools();
    const text = await client.callTool({
      name: "generate_text",
      arguments: { prompt: "hi" },
    });
    expect(text.structuredContent).toHaveProperty("cost_usd");
    const models = await client.callTool({
      name: "list_models",
      arguments: {},
    });
    expect(models.isError).toBeUndefined();
    await client.close();
  });

  it("keeps the CLI's stdout to the answer and puts the cost on stderr", () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    emit({
      content: [
        { type: "text", text: "answer" },
        { type: "text", text: "cost_usd: 1" },
      ],
    });
    expect(out.mock.calls).toEqual([["answer"]]);
    expect(err.mock.calls).toEqual([["cost_usd: 1"]]);
  });
});
