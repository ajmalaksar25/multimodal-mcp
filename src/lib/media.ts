import { openAsBlob } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extensionOf, isYouTubeUrl } from "./paths.js";

export type MediaKind = "image" | "audio" | "video";

const MIME_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".aiff": "audio/aiff",
  ".aif": "audio/aiff",
  ".aac": "audio/aac",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".mpeg": "video/mpeg",
  ".mpg": "video/mpeg",
  ".mov": "video/quicktime",
  ".avi": "video/x-msvideo",
  ".flv": "video/x-flv",
  ".webm": "video/webm",
  ".wmv": "video/x-ms-wmv",
  ".3gp": "video/3gpp",
  ".3gpp": "video/3gpp",
};

export function detectMime(input: string, kind: MediaKind): string | null {
  // Gemini takes a YouTube link as a video part.
  const type = isYouTubeUrl(input)
    ? "video/mp4"
    : MIME_TYPES[extensionOf(input)];
  return type?.startsWith(kind) ? type : null;
}

const JPEG = "\xff\xd8\xff";
const PNG = "\x89PNG\r\n\x1a\n";
const WEBM = "\x1a\x45\xdf\xa3";
const WMV = "\x30\x26\xb2\x75\x8e\x66\xcf\x11";
const MPEG_VIDEO = "\0\0\x01\xb3";
const MPEG_PROGRAM = "\0\0\x01\xba";

function kindsOf(head: string): MediaKind[] {
  const at = (offset: number, ...texts: string[]): boolean =>
    texts.some((text) => head.startsWith(text, offset));

  if (at(0, JPEG, PNG, "GIF87a", "GIF89a")) {
    return ["image"];
  }
  if (at(0, "RIFF", "RF64")) {
    if (at(8, "WEBP")) return ["image"];
    if (at(8, "WAVE")) return ["audio"];
    if (at(8, "AVI ")) return ["video"];
  }
  if (at(0, "\0") && at(4, "ftyp")) {
    const isImage = at(8, "hei", "hev", "mif", "miaf", "msf1", "avif", "avis");
    return isImage ? ["image"] : ["audio", "video"];
  }
  if (at(0, "fLaC") || (at(0, "FORM") && at(8, "AIFF", "AIFC"))) {
    return ["audio"];
  }
  if (at(0, "ID3\x02", "ID3\x03", "ID3\x04") || isAudioFrame(head)) {
    return ["audio"];
  }
  if (at(0, "OggS", WEBM, WMV)) {
    return ["audio", "video"];
  }
  // MOV and M4A without ftyp, which start with a size, not text.
  const isText = /^[\t\n\r -~]{4}/.test(head);
  if (!isText && at(4, "moov", "mdat", "wide", "free", "skip")) {
    return ["audio", "video"];
  }
  if (at(0, "FLV\x01", MPEG_VIDEO, MPEG_PROGRAM)) return ["video"];
  return [];
}

// An MP3 or AAC file without a tag starts with a frame: eleven set bits, then
// fields that can't have every value. Layer I is left out, because a UTF-16 text
// file starts with the same FF FE.
function isAudioFrame(head: string): boolean {
  const [sync = 0, second = 0, third = 0] = Buffer.from(head, "latin1");
  if (sync !== 0xff) return false;
  const isAac = (second & 0xf6) === 0xf0;
  if (isAac) return true;
  const version = (second >> 3) & 3;
  const layer = (second >> 1) & 3;
  const bitrate = third >> 4;
  const sampleRate = (third >> 2) & 3;
  return (
    second >= 0xe0 &&
    version !== 1 &&
    (layer === 1 || layer === 2) &&
    bitrate !== 0 &&
    bitrate !== 15 &&
    sampleRate !== 3
  );
}

export function mediaKind(mimeType: string): MediaKind | null {
  const kind = /^(image|audio|video)\/[\w.+-]+$/i.exec(mimeType)?.[1];
  return (kind?.toLowerCase() as MediaKind | undefined) ?? null;
}

export const INLINE_BYTES = 18 * 1024 * 1024;

// The file is opened only here: a Blob on disk fails once its file has changed.
export async function openMedia(
  filePath: string,
  mimeType: string,
): Promise<Blob> {
  const { size } = await stat(filePath);
  const data =
    size > INLINE_BYTES
      ? await openAsBlob(filePath)
      : new Blob([await readFile(filePath)]);
  const head = Buffer.from(await data.slice(0, 16).arrayBuffer());
  const kind = mediaKind(mimeType);
  if (!kind || !kindsOf(head.toString("latin1")).includes(kind)) {
    throw new Error(
      `${filePath} is not ${kind ?? "media"} data in a supported format. Nothing was sent.`,
    );
  }
  return data;
}

export async function toBase64(data: Blob): Promise<string> {
  return Buffer.from(await data.arrayBuffer()).toString("base64");
}
