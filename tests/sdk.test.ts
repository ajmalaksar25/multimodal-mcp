import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { saveCredentials } from "../src/lib/credentials.js";
import { openMedia } from "../src/lib/media.js";
import { MP4 } from "./fixtures.js";

describe("with the real SDK", () => {
  beforeAll(() => import("@google/genai"), 30_000);

  let home: string;
  let server: Server;
  let requests: Array<{ method?: string; url?: string; key: unknown }>;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "mmcp-sdk-"));
    requests = [];
    server = createServer((req: IncomingMessage, res) => {
      requests.push({
        method: req.method,
        url: req.url,
        key: req.headers["x-goog-api-key"],
      });
      req.resume();
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url?.includes("/upload/")) {
          res.setHeader("x-goog-upload-url", `${base}/put`);
          res.end("{}");
        } else if (req.url?.startsWith("/put")) {
          res.setHeader("x-goog-upload-status", "final");
          res.end('{"file":{"name":"files/a","uri":"u","state":"ACTIVE"}}');
        } else if (req.url?.includes(":generateContent")) {
          res.end('{"candidates":[{"content":{"parts":[{"text":"seen"}]}}]}');
        } else {
          res.end("{}");
        }
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.stubEnv("GOOGLE_GEMINI_BASE_URL", base);
    vi.stubEnv("GOOGLE_VERTEX_BASE_URL", base);
    vi.stubEnv("MULTIMODAL_MCP_HOME", home);
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.resetModules();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await new Promise((done) => server.close(done));
    await rm(home, { recursive: true, force: true });
  });

  it("uploads a file whose name isn't Latin-1, then deletes the upload", async () => {
    const { analyzeMedia } = await import("../src/providers/gemini.js");
    const filePath = join(home, "Recording at 3.04.05\u202fPM.mov");
    writeFileSync(filePath, MP4);
    const mimeType = "video/quicktime";
    const result = await analyzeMedia({
      model: "m",
      filePath,
      mimeType,
      data: await openMedia(filePath, mimeType),
      prompt: "describe",
      inlineThresholdBytes: 0,
    });
    expect(result.text).toBe("seen");
    expect(requests.at(-1)).toMatchObject({ method: "DELETE" });
    expect(requests.at(-1)?.url).toContain("files/a");
  });

  it("cleans a badly pasted key instead of failing with the key in the error", async () => {
    vi.stubEnv("GEMINI_API_KEY", "\u200bSECRET\nKEY ");
    const { handleGenerateText } = await import("../src/tools/generateText.js");
    const result = await handleGenerateText({ prompt: "hi" });
    expect(result.content[0]?.text).toBe("seen");
    expect(requests[0]?.key).toBe("SECRETKEY");
  });

  it("calls v1beta, where the preview models and Gemini Omni are", async () => {
    vi.stubEnv("GOOGLE_GENAI_API_VERSION", "v1");
    const { handleGenerateText } = await import("../src/tools/generateText.js");
    await handleGenerateText({ prompt: "hi" });
    expect(requests[0]?.url).toMatch(/^\/v1beta\//);
  });

  it("keeps the gemini backend on AI Studio when the SDK's Vertex switch is set", async () => {
    vi.stubEnv("GOOGLE_GENAI_USE_VERTEXAI", "true");
    const { getClient } = await import("../src/providers/gemini.js");
    expect((await getClient("gemini")).vertexai).toBe(false);
  });

  it("uses the plugin's key when there is one, and the shell's otherwise", async () => {
    const { handleGenerateText } = await import("../src/tools/generateText.js");
    vi.stubEnv("MULTIMODAL_GEMINI_API_KEY", "");
    await handleGenerateText({ prompt: "hi" });
    vi.stubEnv("MULTIMODAL_GEMINI_API_KEY", "plugin-key");
    vi.resetModules();
    const again = await import("../src/tools/generateText.js");
    await again.handleGenerateText({ prompt: "hi" });
    expect(requests.map((r) => r.key)).toEqual(["test-key", "plugin-key"]);
  });

  it("a blank key variable doesn't hide the stored key, and a login after start-up counts", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    const { handleGenerateText } = await import("../src/tools/generateText.js");
    const before = await handleGenerateText({ prompt: "hi" });
    expect(before.content[0]?.text).toContain("multimodal-mcp login");
    saveCredentials({ GEMINI_API_KEY: "stored-key" });
    const after = await handleGenerateText({ prompt: "hi" });
    expect(after.content[0]?.text).toBe("seen");
    expect(requests[0]?.key).toBe("stored-key");
  });
});
