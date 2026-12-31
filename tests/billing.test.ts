import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { GoogleGenAI } from "@google/genai";
import { afterEach, describe, expect, it } from "vitest";
import { MaybeBilledError, wasCutOff } from "../src/providers/billing.js";
import * as gemini from "../src/providers/gemini.js";

afterEach(() => gemini.setClient("gemini", null));

// What each kind of failure looks like after it went through the real SDK.
async function failure(
  model: string,
  reply: "drop" | number,
): Promise<unknown> {
  const server = createServer((req, res) => {
    if (reply === "drop") return req.socket.destroy();
    res.writeHead(reply, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: reply, message: "no" } }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const client = new GoogleGenAI({ apiKey: "k", httpOptions: { baseUrl } });
  gemini.setClient("gemini", client);
  try {
    const call = /omni/.test(model)
      ? gemini.generateVideo({
          model,
          prompt: "x",
          outputDir: ".",
          filenameFn: () => "never.mp4",
        })
      : gemini.generateText({ model, prompt: "x" });
    return await call.catch((error) => error);
  } finally {
    server.close();
  }
}

describe("failed calls that may be billed", () => {
  it.each([
    "gemini-3.5-flash",
    "gemini-omni-flash-preview",
  ])("%s: when the connection ends early, not when it is refused", async (model) => {
    expect(await failure(model, "drop")).toBeInstanceOf(MaybeBilledError);
    expect(await failure(model, 504)).toBeInstanceOf(MaybeBilledError);
    const refused = await failure(model, 400);
    expect(refused).toBeInstanceOf(Error);
    expect(refused).not.toBeInstanceOf(MaybeBilledError);
  });

  it("doesn't count a request that was never sent", async () => {
    const unreachable = await fetch("http://127.0.0.1:59999").catch((e) => e);
    expect(unreachable).toBeInstanceOf(Error);
    expect(wasCutOff(unreachable)).toBe(false);
    expect(wasCutOff(new Error("aspect_ratio is not supported"))).toBe(false);
  });
});
