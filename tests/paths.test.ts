import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configDir } from "../src/lib/credentials.js";
import { resolvePath } from "../src/lib/paths.js";
import { handleAnalyzeImage } from "../src/tools/analyzeImage.js";

describe("user-given paths", () => {
  afterEach(() => {
    delete process.env.MULTIMODAL_MCP_HOME;
  });

  it("expands a leading ~ and leaves other paths alone", () => {
    expect(resolvePath("~")).toBe(homedir());
    expect(resolvePath("~/my pics/a.png")).toBe(
      join(homedir(), "my pics", "a.png"),
    );
    expect(resolvePath("~backup/a.png")).toBe(resolve("~backup/a.png"));
    expect(resolvePath("a~/b.png")).toBe(resolve("a~/b.png"));
    expect(resolvePath("/tmp/a b.png")).toBe(resolve("/tmp/a b.png"));
  });

  it("analyze tools look for ~ paths in the home folder", async () => {
    const result = await handleAnalyzeImage({ image: "~/mmcp-missing.png" });
    expect(result.content[0]?.text).toContain(
      join(homedir(), "mmcp-missing.png"),
    );
  });

  it("a blank MULTIMODAL_MCP_HOME means the default, not the current folder", () => {
    process.env.MULTIMODAL_MCP_HOME = "";
    expect(configDir()).toBe(join(homedir(), ".multimodal-mcp"));
  });
});
