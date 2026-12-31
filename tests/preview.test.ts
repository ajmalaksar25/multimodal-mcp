import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewOf, shrinkPng } from "../src/lib/preview.js";
import * as gemini from "../src/providers/gemini.js";
import { handleGenerateImage } from "../src/tools/generateImage.js";

type Pixel = (x: number, y: number) => number[];

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const word = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  return Buffer.concat([word(data.length), body, word(crc32(body))]);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const [pa, pb, pc] = [a, b, c].map((n) => Math.abs(p - n)) as [
    number,
    number,
    number,
  ];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// Row y uses filter y % 5, so every PNG filter is read.
function makePng(width: number, height: number, pixel: Pixel): Buffer {
  const channels = pixel(0, 0).length;
  const value = (x: number, y: number, c: number) =>
    x < 0 || y < 0 ? 0 : (pixel(x, y)[c] as number);
  const rows: number[] = [];
  for (let y = 0; y < height; y++) {
    rows.push(y % 5);
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < channels; c++) {
        const left = value(x - 1, y, c);
        const up = value(x, y - 1, c);
        const guess = [
          0,
          left,
          up,
          (left + up) >> 1,
          paeth(left, up, x && y ? value(x - 1, y - 1, c) : 0),
        ][y % 5] as number;
        rows.push((value(x, y, c) - guess) & 255);
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  const data = deflateSync(Buffer.from(rows));
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", data.subarray(0, 20)),
    chunk("IDAT", data.subarray(20)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function readUnfiltered(png: Buffer) {
  const length = png.readUInt32BE(33);
  const chunkEnd = 41 + length;
  expect(png.readUInt32BE(chunkEnd)).toBe(crc32(png.subarray(37, chunkEnd)));
  return {
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
    rows: inflateSync(png.subarray(41, chunkEnd)),
  };
}

describe("image previews", () => {
  it("averages blocks of pixels, whatever filters the PNG uses", () => {
    const pixel: Pixel = (x, y) => [x * 9, y * 9, (x * 7 + y * 13) % 256];
    const small = readUnfiltered(
      shrinkPng(makePng(20, 10, pixel), 10) as Buffer,
    );
    expect([small.width, small.height]).toEqual([10, 5]);
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 10; x++) {
        const block = [0, 1].flatMap((v) =>
          [0, 1].map((u) => pixel(x * 2 + u, y * 2 + v)),
        );
        const average = [0, 1, 2].map((c) =>
          Math.round(block.reduce((sum, p) => sum + (p[c] ?? 0), 0) / 4),
        );
        const at = y * 31 + 1 + x * 3;
        expect([...small.rows.subarray(at, at + 3)]).toEqual(average);
      }
    }
  });

  it("keeps transparency and never makes a side of zero", () => {
    const line = makePng(40, 1, () => [10, 20, 30, 40]);
    const small = readUnfiltered(shrinkPng(line, 10) as Buffer);
    expect([small.width, small.height]).toEqual([10, 1]);
    expect([...small.rows.subarray(1, 5)]).toEqual([10, 20, 30, 40]);
  });

  it("leaves a small image and anything that isn't PNG as they are", () => {
    expect(
      shrinkPng(
        makePng(4, 4, () => [1, 2, 3]),
        10,
      ),
    ).toBeUndefined();
    expect(shrinkPng(Buffer.from("not an image"), 10)).toBeUndefined();
  });

  describe("in generate_image", () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "mmcp-preview-"));
      vi.stubEnv("MULTIMODAL_MCP_OUTPUT_DIR", dir);
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    });

    async function generate(
      name: string,
      mimeType: string,
      data: Buffer,
      count = 1,
    ) {
      const path = join(dir, name);
      await writeFile(path, data);
      vi.spyOn(gemini, "generateImage").mockResolvedValue({
        model: "gemini-3.1-flash-lite-image",
        files: Array(count).fill({ path, mimeType, bytes: data.length }),
      });
      return (preview?: boolean) =>
        handleGenerateImage({ prompt: "x", preview });
    }

    it("returns the picture only when asked", async () => {
      const call = await generate("a.jpg", "image/jpeg", Buffer.from("jpeg"));
      expect((await call()).content.map((c) => c.type)).toEqual([
        "text",
        "text",
      ]);
      expect((await call(true)).content[2]).toEqual({
        type: "image",
        data: Buffer.from("jpeg").toString("base64"),
        mimeType: "image/jpeg",
      });
    });

    it("says which of several pictures it shows", async () => {
      const call = await generate("a.jpg", "image/jpeg", Buffer.from("j"), 3);
      expect((await call(true)).content[3]).toMatchObject({
        text: expect.stringContaining("1 of 3"),
      });
    });

    it.each([
      ["too large", Buffer.alloc(700_001)],
      ["broken", makePng(600, 2, () => [1, 2, 3]).subarray(0, 60)],
    ])("still succeeds when the picture is %s", async (_, data) => {
      const mime = data.length > 100 ? "image/jpeg" : "image/png";
      const result = await (await generate("a", mime, data))(true);
      expect(result.isError).toBeUndefined();
      expect(result.content[2]).toMatchObject({
        text: expect.stringContaining("No preview"),
      });
    });
  });

  it("makes a preview of a full-size image quickly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mmcp-preview-"));
    const path = join(dir, "big.png");
    await writeFile(
      path,
      makePng(1024, 1024, (x, y) => [x & 255, y & 255, 9]),
    );
    const preview = (await previewOf(path, "image/png")) as Buffer;
    expect(readUnfiltered(preview).width).toBe(512);
    await rm(dir, { recursive: true, force: true });
  });
});
