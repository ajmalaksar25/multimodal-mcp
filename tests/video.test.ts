import { describe, expect, it } from "vitest";
import {
  detectVideoMimeType,
  INLINE_VIDEO_THRESHOLD_BYTES,
  VIDEO_PROCESSING_TIMEOUT_MS,
} from "../src/lib/video.js";

describe("video mime type detection", () => {
  it.each([
    [".mp4", "video/mp4"],
    [".mpeg", "video/mpeg"],
    [".mpg", "video/mpeg"],
    [".mov", "video/quicktime"],
    [".avi", "video/x-msvideo"],
    [".flv", "video/x-flv"],
    [".webm", "video/webm"],
    [".wmv", "video/x-ms-wmv"],
    [".3gp", "video/3gpp"],
    [".3gpp", "video/3gpp"],
  ])("maps %s -> %s", (ext, mime) => {
    expect(detectVideoMimeType(`foo${ext}`)).toBe(mime);
  });

  it("is case-insensitive on the extension", () => {
    expect(detectVideoMimeType("IMG_1234.MP4")).toBe("video/mp4");
    expect(detectVideoMimeType("clip.MOV")).toBe("video/quicktime");
  });

  it("returns null for unsupported extensions", () => {
    expect(detectVideoMimeType("foo.mkv")).toBe(null);
    expect(detectVideoMimeType("foo.ogv")).toBe(null);
    expect(detectVideoMimeType("foo")).toBe(null);
  });

  it("inline threshold is 18 MB", () => {
    expect(INLINE_VIDEO_THRESHOLD_BYTES).toBe(18 * 1024 * 1024);
  });

  it("processing timeout is 15 minutes (videos transcode slowly)", () => {
    expect(VIDEO_PROCESSING_TIMEOUT_MS).toBe(15 * 60_000);
  });
});
