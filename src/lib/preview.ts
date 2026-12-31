import { readFile } from "node:fs/promises";
import { deflateSync, inflateSync } from "node:zlib";

const PREVIEW_SIDE = 512;
// Claude Desktop refuses a tool result over 1 MB, and base64 adds a third.
const MAX_PREVIEW_BYTES = 700_000;

const SIGNATURE = Buffer.from("\x89PNG\r\n\x1a\n", "latin1");
const CHANNELS: Record<number, number> = { 2: 3, 6: 4 };

export async function previewOf(
  path: string,
  mimeType: string,
): Promise<Buffer | undefined> {
  const original = await readFile(path);
  const image =
    mimeType === "image/png"
      ? (shrinkPng(original, PREVIEW_SIDE) ?? original)
      : original;
  return image.length <= MAX_PREVIEW_BYTES ? image : undefined;
}

// Undefined when it is small enough already or of a kind image models don't
// make (palette, grey, 16-bit, interlaced).
export function shrinkPng(png: Buffer, maxSide: number): Buffer | undefined {
  if (!png.subarray(0, 8).equals(SIGNATURE)) return undefined;
  const header = png.subarray(16, 29);
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const [bitDepth, colorType = 0, , , interlaced] = header.subarray(8);
  const channels = CHANNELS[colorType];
  const step = Math.ceil(Math.max(width, height) / maxSide);
  if (!channels || bitDepth !== 8 || interlaced || step < 2) return undefined;

  const pixels = readPixels(png, width, height, channels);
  const outWidth = Math.floor(width / step) || 1;
  const outHeight = Math.floor(height / step) || 1;
  const rows = Buffer.alloc(outHeight * (outWidth * channels + 1));
  let at = 0;
  for (let y = 0; y < outHeight; y++) {
    rows[at++] = 0;
    for (let x = 0; x < outWidth; x++) {
      for (let c = 0; c < channels; c++) {
        let sum = 0;
        for (let v = 0; v < step; v++) {
          for (let u = 0; u < step; u++) {
            const row = Math.min(y * step + v, height - 1);
            const column = Math.min(x * step + u, width - 1);
            sum += pixels[(row * width + column) * channels + c] ?? 0;
          }
        }
        rows[at++] = Math.round(sum / step ** 2);
      }
    }
  }

  const outHeader = Buffer.from(header);
  outHeader.writeUInt32BE(outWidth, 0);
  outHeader.writeUInt32BE(outHeight, 4);
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", outHeader),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function readPixels(
  png: Buffer,
  width: number,
  height: number,
  channels: number,
): Buffer {
  const stride = width * channels;
  const raw = inflateSync(imageData(png), {
    maxOutputLength: (stride + 1) * height,
  });
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const at = y * stride + i;
      const left = i >= channels ? (pixels[at - channels] ?? 0) : 0;
      const up = y > 0 ? (pixels[at - stride] ?? 0) : 0;
      const upLeft =
        y > 0 && i >= channels ? (pixels[at - stride - channels] ?? 0) : 0;
      pixels[at] =
        (raw[y * (stride + 1) + 1 + i] ?? 0) +
        predict(filter, left, up, upLeft);
    }
  }
  return pixels;
}

function predict(
  filter: number | undefined,
  left: number,
  up: number,
  upLeft: number,
): number {
  if (filter === 1) return left;
  if (filter === 2) return up;
  if (filter === 3) return (left + up) >> 1;
  if (filter !== 4) return 0;
  const toLeft = Math.abs(up - upLeft);
  const toUp = Math.abs(left - upLeft);
  const toUpLeft = Math.abs(left + up - 2 * upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  return toUp <= toUpLeft ? up : upLeft;
}

function imageData(png: Buffer): Buffer {
  const parts: Buffer[] = [];
  let at = SIGNATURE.length;
  while (at + 8 <= png.length) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") {
      parts.push(png.subarray(at + 8, at + 8 + length));
    }
    at += length + 12;
  }
  return Buffer.concat(parts);
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

// zlib.crc32 needs Node 20.15; package.json promises 20.
function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return ~crc >>> 0;
}
