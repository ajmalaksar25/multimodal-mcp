import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectMime, mediaKind, openMedia } from "../src/lib/media.js";
import * as gemini from "../src/providers/gemini.js";
import { handleAnalyzeImage } from "../src/tools/analyzeImage.js";
import { handleGenerateImage } from "../src/tools/generateImage.js";
import { PNG } from "./fixtures.js";

let tmp: string;
let path: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "mmcp-media-"));
  path = join(tmp, "file");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(tmp, { recursive: true, force: true });
});

const check = async (head: string | Buffer, mimeType: string) => {
  await writeFile(
    path,
    typeof head === "string" ? Buffer.from(head, "latin1") : head,
  );
  return openMedia(path, mimeType).then(
    () => "ok",
    (error: Error) => error.message,
  );
};

describe("media type by extension", () => {
  it.each([
    ["a.jpg", "image", "image/jpeg"],
    ["a.jpeg", "image", "image/jpeg"],
    ["a.PNG", "image", "image/png"],
    ["a.webp", "image", "image/webp"],
    ["a.gif", "image", "image/gif"],
    ["a.heic", "image", "image/heic"],
    ["a.heif", "image", "image/heif"],
    ["a.MP3", "audio", "audio/mpeg"],
    ["a.ogg", "audio", "audio/ogg"],
    ["a.oga", "audio", "audio/ogg"],
    ["a.opus", "audio", "audio/ogg"],
    ["a.wav", "audio", "audio/wav"],
    ["a.flac", "audio", "audio/flac"],
    ["a.aiff", "audio", "audio/aiff"],
    ["a.aif", "audio", "audio/aiff"],
    ["a.aac", "audio", "audio/aac"],
    ["a.m4a", "audio", "audio/mp4"],
    ["a.mp4", "video", "video/mp4"],
    ["a.mpeg", "video", "video/mpeg"],
    ["a.mpg", "video", "video/mpeg"],
    ["a.MOV", "video", "video/quicktime"],
    ["a.avi", "video", "video/x-msvideo"],
    ["a.flv", "video", "video/x-flv"],
    ["a.webm", "video", "video/webm"],
    ["a.wmv", "video", "video/x-ms-wmv"],
    ["a.3gp", "video", "video/3gpp"],
    ["a.3gpp", "video", "video/3gpp"],
  ] as const)("%s is %s of type %s", (path, kind, type) => {
    for (const other of ["image", "audio", "video"] as const) {
      expect(detectMime(path, other)).toBe(other === kind ? type : null);
    }
  });

  it.each([
    "a.bmp",
    "a.svg",
    "a.txt",
    "a.mkv",
    "a.ogv",
    "a",
  ])("doesn't know %s", (path) => {
    for (const kind of ["image", "audio", "video"] as const) {
      expect(detectMime(path, kind)).toBeNull();
    }
  });
});

describe("media content check", () => {
  it.each([
    ["JPEG", "\xff\xd8\xff\xe1", "image/jpeg"],
    ["PNG", "\x89PNG\r\n\x1a\n", "image/png"],
    ["GIF", "GIF89a", "image/gif"],
    ["WebP", "RIFF\x01\x02\n\x04WEBPVP8 ", "image/webp"],
    ["HEIC", "\0\0\0\x18ftypheic", "image/heic"],
    ["HEIF", "\0\0\0\x18ftypmif1", "image/heif"],
    ["HEIF, newer brand", "\0\0\0\x18ftypmiaf", "image/heif"],
    ["WAV", "RIFF\x01\x02\x03\x04WAVE", "audio/wav"],
    ["FLAC", "fLaC", "audio/flac"],
    ["AIFF", "FORM\0\0\0\0AIFF", "audio/aiff"],
    ["MP3 with a tag", "ID3\x03", "audio/mpeg"],
    ["MP3 without one", "\xff\xfb\x90\x64", "audio/mpeg"],
    ["MPEG-2 MP3", "\xff\xf3\x44\xc4", "audio/mpeg"],
    ["AAC", "\xff\xf1\x50\x80", "audio/aac"],
    ["Ogg", "OggS\0\x02", "audio/ogg"],
    ["M4A", "\0\0\0\x20ftypM4A ", "audio/mp4"],
    ["M4A without ftyp", "\x05\0\0\0mdat", "audio/mp4"],
    ["MP4", "\0\0\0\x20ftypisom", "video/mp4"],
    ["MOV", "\0\0\0\x14ftypqt  ", "video/quicktime"],
    ["MOV without ftyp", "\0\0\0\x08wide", "video/quicktime"],
    ["MOV with a long first block", "\x05\0\0\0mdat", "video/quicktime"],
    ["3GP", "\0\0\0\x18ftyp3gp4", "video/3gpp"],
    ["WebM", "\x1a\x45\xdf\xa3", "video/webm"],
    ["AVI", "RIFF\x01\x02\x03\x04AVI LIST", "video/x-msvideo"],
    ["WMV", "\x30\x26\xb2\x75\x8e\x66\xcf\x11", "video/x-ms-wmv"],
    ["FLV", "FLV\x01\x05", "video/x-flv"],
    ["MPEG", "\0\0\x01\xba\x44", "video/mpeg"],
  ])("takes %s", async (_name, head, mimeType) => {
    expect(await check(head, mimeType)).toBe("ok");
  });

  it.each([
    ["a private key", "-----BEGIN OPENSSH PRIVATE KEY-----"],
    ["a short text", "x"],
    ["nothing", ""],
    ["UTF-16 text", "\xff\xfe-\0-\0-\0B\0"],
    ["text that looks like a MOV", "The free world"],
    ["text with a MOV name in it", "the moov notes: password"],
    ["a zip", "PK\x03\x04"],
    ["a PDF", "%PDF-1.7"],
    ["an SQLite database", "SQLite format 3\0"],
  ])("refuses %s, whatever type it is given", async (_name, head) => {
    for (const type of ["image/png", "audio/mpeg", "video/mp4"]) {
      expect(await check(head, type)).toContain("Nothing was sent");
    }
  });

  it("refuses media of another kind and other mime types", async () => {
    expect(await check(PNG, "audio/mpeg")).toContain("not audio data");
    expect(await check(PNG, "text/plain")).toContain("not media data");
  });

  it("knows which mime types name media", () => {
    expect(mediaKind("image/svg+xml")).toBe("image");
    expect(mediaKind("Video/MP4")).toBe("video");
    for (const type of ["text/plain", "image", "image/", "x-image/png", ""]) {
      expect(mediaKind(type)).toBeNull();
    }
  });
});

describe("a file that changes after it was checked", () => {
  it("is sent as it was checked, or not at all", async () => {
    await writeFile(path, PNG);
    const small = await openMedia(path, "image/png");
    await writeFile(path, "secret");
    expect(Buffer.from(await small.arrayBuffer())).toEqual(PNG);

    await writeFile(path, Buffer.concat([PNG, Buffer.alloc(21 * 1024 * 1024)]));
    const large = await openMedia(path, "image/png");
    await writeFile(path, "secret");
    await expect(large.arrayBuffer()).rejects.toThrow(/could not be read/);
  });
});

describe("tools send media only", () => {
  it("analyze refuses a mime type that isn't media, for files and URLs", async () => {
    const send = vi.spyOn(gemini, "analyzeMedia");
    await writeFile(path, PNG);
    for (const image of [path, "https://example.com/a"]) {
      const result = await handleAnalyzeImage({
        image,
        mime_type: "text/plain",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("Invalid mime_type");
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("analyze refuses a text file and a folder, also among real images", async () => {
    const send = vi.spyOn(gemini, "analyzeMedia");
    await writeFile(path, PNG);
    const text = join(tmp, "notes.png");
    await writeFile(text, "not an image");
    for (const bad of [text, tmp]) {
      const result = await handleAnalyzeImage({
        image: [path, bad],
        mime_type: "image/png",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(bad);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("generate refuses a reference image that isn't one", async () => {
    const send = vi.spyOn(gemini, "generateImage");
    const text = join(tmp, "notes.png");
    await writeFile(text, "not an image");
    const result = await handleGenerateImage({
      prompt: "x",
      input_images: [text],
      output_dir: tmp,
    });
    expect(result.content[0]?.text).toContain("not image data");
    expect(send).not.toHaveBeenCalled();
  });
});
