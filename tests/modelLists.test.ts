import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  callModel,
  clearModelCache,
  listModels,
  selectModel,
} from "../src/models/registry.js";
import { OpenAIProvider } from "../src/providers/openai.js";

// The saved lists, with OpenAI's API replaced by a fetch stub. clearModelCache
// stands for a new session: it forgets memory and keeps the files.
describe("saved model lists", () => {
  const saved = { ...process.env };
  let home: string;
  let offered: string[];
  let online: boolean;
  let fetchMock: ReturnType<typeof vi.fn>;

  const file = () => join(home, "models", "openai.json");
  const read = () => JSON.parse(readFileSync(file(), "utf8"));
  const age = (ms: number) =>
    writeFileSync(file(), JSON.stringify({ ...read(), at: Date.now() - ms }));
  const ids = async (refresh?: boolean) =>
    (await listModels({ refresh })).map((m) => m.id);
  const HOUR = 60 * 60_000;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "mmcp-lists-"));
    Object.assign(process.env, {
      MULTIMODAL_MCP_HOME: home,
      MULTIMODAL_MCP_OFFLINE: "",
      GEMINI_API_KEY: "",
      OPENAI_API_KEY: "sk-first-key",
    });
    offered = ["gpt-6-luna", "gpt-image-2.6-flare"];
    online = true;
    fetchMock = vi.fn(async () => ({
      ok: online,
      status: online ? 200 : 401,
      json: async () => ({ data: offered.map((id) => ({ id })) }),
      text: async () => "no",
      body: null,
    }));
    vi.stubGlobal("fetch", fetchMock);
    clearModelCache();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    clearModelCache();
    Object.assign(process.env, saved);
    await rm(home, { recursive: true, force: true });
  });

  it("asks once, however many calls and sessions need the list", async () => {
    await Promise.all([ids(), ids()]);
    clearModelCache();
    expect(await ids()).toEqual(offered);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("stores the provider's answer and no key", async () => {
    await ids();
    expect(readFileSync(file(), "utf8")).not.toContain("sk-first-key");
    expect(read().models).toEqual(offered.map((id) => ({ id })));
    expect(readdirSync(join(home, "models"))).toEqual(["openai.json"]);
  });

  it("asks again when the key or the wish changes", async () => {
    // Even in the millisecond the list was read.
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    await ids();
    offered = ["gpt-7-luna"];
    expect(await ids(true)).toEqual(offered);
    offered = ["gpt-8-luna"];
    process.env.OPENAI_API_KEY = "sk-second-key";
    expect(await ids()).toEqual(offered);
  });

  it("answers from an old list at once and renews it behind", async () => {
    await ids();
    age(25 * HOUR);
    clearModelCache();
    const before = offered;
    offered = ["gpt-7-luna"];
    expect(await ids()).toEqual(before);
    await vi.waitFor(() => expect(read().models[0].id).toBe("gpt-7-luna"));
    expect(await ids()).toEqual(offered);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uses the bundled models when it can't ask, without saving them", async () => {
    online = false;
    expect(await ids()).toContain("gpt-6-luna");
    await ids();
    expect(existsSync(file())).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce(); // and doesn't ask again at once
  });

  it("keeps the old list when it can't renew it", async () => {
    offered = ["gpt-9-luna"];
    await ids();
    online = false;
    expect(await ids(true)).toEqual(["gpt-9-luna"]);
  });

  it.each([
    "",
    "{",
    "[]",
    '{"account":"x","at":1,"models":[{}]}',
  ])("asks again when the file is damaged: %s", async (text) => {
    await ids();
    writeFileSync(file(), text);
    clearModelCache();
    expect(await ids()).toEqual(offered);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("looks again for a named model that is newer than the list", async () => {
    await ids();
    age(HOUR);
    clearModelCache();
    offered = [...offered, "gpt-image-2.7-flare"];
    const selected = await selectModel({
      model: "gpt-image-2.7-flare",
      capability: "image_generation",
    });
    expect("model" in selected && selected.model.capabilities).toEqual([
      "image_generation",
    ]);
  });

  describe("when a model is gone", () => {
    const gone = new Error("OpenAI /images failed (404): model_not_found");
    const provider = new OpenAIProvider();
    const call = (id: string, error: Error) =>
      callModel(
        { provider, model: provider.describeModel({ id }) },
        "image_generation",
        () => Promise.reject(error),
      );

    it("names the model to use, and stops offering the old one", async () => {
      offered = ["gpt-image-2.5-flare"];
      await ids();
      offered = ["gpt-image-2.6-flare"];
      await expect(call("gpt-image-2.5-flare", gone)).rejects.toThrow(
        /openai:gpt-image-2.5-flare is not offered.*use openai:gpt-image-2.6-flare/,
      );
      expect(await ids()).toEqual(offered);
    });

    it("passes other errors on without asking for the list", async () => {
      const quota = new Error("quota exceeded");
      await expect(call("gpt-image-2.5-flare", quota)).rejects.toBe(quota);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("keeps a 404 about something else as it is", async () => {
      await expect(call("gpt-image-2.6-flare", gone)).rejects.toBe(gone);
    });
  });
});
