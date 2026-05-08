import { describe, expect, it } from "vitest";
import {
  detectImageMimeType,
  INLINE_IMAGE_THRESHOLD_BYTES,
} from "../src/lib/image.js";

describe("image mime type detection", () => {
  it.each([
    [".jpg", "image/jpeg"],
    [".jpeg", "image/jpeg"],
    [".png", "image/png"],
    [".webp", "image/webp"],
    [".gif", "image/gif"],
    [".heic", "image/heic"],
    [".heif", "image/heif"],
  ])("maps %s -> %s", (ext, mime) => {
    expect(detectImageMimeType(`foo${ext}`)).toBe(mime);
  });

  it("is case-insensitive on the extension", () => {
    expect(detectImageMimeType("IMG_1234.JPG")).toBe("image/jpeg");
    expect(detectImageMimeType("photo.PNG")).toBe("image/png");
  });

  it("returns null for unsupported extensions", () => {
    expect(detectImageMimeType("foo.bmp")).toBe(null);
    expect(detectImageMimeType("foo.svg")).toBe(null);
    expect(detectImageMimeType("foo")).toBe(null);
  });

  it("inline threshold is 18 MB", () => {
    expect(INLINE_IMAGE_THRESHOLD_BYTES).toBe(18 * 1024 * 1024);
  });
});
