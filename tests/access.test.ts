import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { permittedFile, permittedPath } from "../src/lib/access.js";
import * as gemini from "../src/providers/gemini.js";
import { handleAnalyzeImage } from "../src/tools/analyzeImage.js";
import { handleGenerateImage } from "../src/tools/generateImage.js";
import { PNG } from "./fixtures.js";

let tmp: string;
let inside: string;
let outside: string;

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "mmcp-access-")));
  inside = join(tmp, "allowed");
  outside = join(tmp, "allowed-not"); // shares the allowed folder's prefix
  for (const dir of [inside, outside]) {
    await mkdir(dir);
    await writeFile(join(dir, "a.png"), PNG);
  }
  vi.stubEnv("MULTIMODAL_MCP_OUTPUT_DIR", join(tmp, "out"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(tmp, { recursive: true, force: true });
});

const allow = (...dirs: string[]) =>
  vi.stubEnv("MULTIMODAL_MCP_ALLOWED_DIRS", dirs.join(delimiter));

describe("MULTIMODAL_MCP_ALLOWED_DIRS", () => {
  it("allows any local path when unset or blank", async () => {
    const path = join(outside, "a.png");
    expect(await permittedPath(path)).toBe(path);
    allow("");
    expect(await permittedPath(path)).toBe(path);
  });

  it("allows the folders, what is in them, and nothing else", async () => {
    allow(join(tmp, "missing"), inside);
    for (const path of [
      inside,
      join(inside, "a.png"),
      join(inside, "new", "deeper"),
      join(inside, "..name"),
    ]) {
      expect(await permittedPath(path)).toBe(path);
    }
    for (const path of [tmp, outside, join(inside, "..", "allowed-not")]) {
      await expect(permittedPath(path)).rejects.toThrow(/outside the folders/);
    }
  });

  it("refuses everything when it names no folder", async () => {
    allow(" ", " ");
    await expect(permittedPath(inside)).rejects.toThrow(/outside the folders/);
  });

  it("follows links before deciding", async () => {
    allow(inside);
    // A junction needs no special rights on Windows.
    await symlink(outside, join(inside, "link"), "junction");
    await expect(permittedPath(join(inside, "link", "a.png"))).rejects.toThrow(
      /outside the folders/,
    );
    await expect(permittedPath(join(inside, "link", "new"))).rejects.toThrow(
      /outside the folders/,
    );
    await symlink(join(tmp, "gone"), join(inside, "dangling"), "junction");
    await expect(permittedPath(join(inside, "dangling"))).rejects.toThrow();
    // The caller gets the target, so moving the link later changes nothing.
    await symlink(join(inside), join(inside, "own"), "junction");
    expect(await permittedPath(join(inside, "own", "a.png"))).toBe(
      join(inside, "a.png"),
    );
  });

  it("always allows the folders generated files are saved in", async () => {
    allow(inside);
    const saved = join(tmp, "out", "images", "a.png");
    expect(await permittedPath(saved)).toBe(saved);
    await expect(permittedPath(join(tmp, "out", "key"))).rejects.toThrow();
  });

  it("covers inputs, reference images and the output folder", async () => {
    allow(inside);
    const analyze = vi.spyOn(gemini, "analyzeMedia");
    const generate = vi.spyOn(gemini, "generateImage");
    const results = [
      await handleAnalyzeImage({ image: join(outside, "a.png") }),
      await handleGenerateImage({
        prompt: "x",
        input_images: [join(outside, "a.png")],
      }),
      await handleGenerateImage({
        prompt: "x",
        output_dir: join(outside, "new"),
      }),
    ];
    for (const result of results) {
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("outside the folders");
    }
    expect(existsSync(join(outside, "new"))).toBe(false);
    expect(analyze).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
});

describe("files a tool may read", () => {
  it("takes regular files only", async () => {
    const path = join(inside, "a.png");
    expect(await permittedFile(path, "Image file")).toBe(path);
    await expect(permittedFile(inside, "Image file")).rejects.toThrow(
      /not a regular file/,
    );
    await expect(
      permittedFile(join(inside, "b.png"), "Image file"),
    ).rejects.toThrow(/^Image file not found/);
  });

  it.skipIf(process.platform === "win32")("refuses a device", async () => {
    await expect(permittedFile("/dev/zero", "Image file")).rejects.toThrow(
      /not a regular file/,
    );
  });
});

describe.runIf(process.platform === "win32")("Windows network paths", () => {
  const shares = [
    "\\\\host.invalid\\share\\a.png",
    "//host.invalid/share/a.png",
    "\\/host.invalid\\share\\a.png",
    "\\\\?\\UNC\\host.invalid\\share\\a.png",
    "\\\\.\\pipe\\name",
  ];

  it("are refused by default and outside the allowed folders", async () => {
    for (const path of shares) {
      await expect(permittedPath(path)).rejects.toThrow(/Network path refused/);
    }
    allow(inside, "\\\\other.invalid\\share", "\\\\host.invalid\\shared");
    for (const path of shares) {
      await expect(permittedPath(path)).rejects.toThrow(/Network path refused/);
    }
  });

  it("are refused by every tool that takes a path", async () => {
    for (const path of shares) {
      const results = [
        await handleAnalyzeImage({ image: path }),
        await handleGenerateImage({ prompt: "x", input_images: [path] }),
        await handleGenerateImage({ prompt: "x", output_dir: path }),
      ];
      for (const result of results) {
        expect(result.content[0]?.text).toContain("Network path refused");
      }
    }
  });
});
