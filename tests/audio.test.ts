import { describe, expect, it } from "vitest";
import {
  detectAudioMimeType,
  INLINE_AUDIO_THRESHOLD_BYTES,
} from "../src/lib/audio.js";

describe("audio mime type detection", () => {
  it.each([
    [".mp3", "audio/mpeg"],
    [".ogg", "audio/ogg"],
    [".oga", "audio/ogg"],
    [".opus", "audio/ogg"],
    [".wav", "audio/wav"],
    [".flac", "audio/flac"],
    [".aiff", "audio/aiff"],
    [".aif", "audio/aiff"],
    [".aac", "audio/aac"],
    [".m4a", "audio/mp4"],
  ])("maps %s -> %s", (ext, mime) => {
    expect(detectAudioMimeType(`foo${ext}`)).toBe(mime);
  });

  it("is case-insensitive on the extension", () => {
    expect(detectAudioMimeType("foo.MP3")).toBe("audio/mpeg");
    expect(detectAudioMimeType("foo.OGG")).toBe("audio/ogg");
  });

  it("returns null for unsupported extensions", () => {
    expect(detectAudioMimeType("foo.txt")).toBe(null);
    expect(detectAudioMimeType("foo")).toBe(null);
  });

  it("inline threshold is 18 MB (leaves Gemini envelope headroom)", () => {
    expect(INLINE_AUDIO_THRESHOLD_BYTES).toBe(18 * 1024 * 1024);
  });
});
