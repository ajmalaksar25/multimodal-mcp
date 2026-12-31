import { open } from "node:fs/promises";

export type MediaKind = "image" | "audio" | "video";

// What a file holds, by its first bytes (as latin1 text). MP4 and its
// relatives, WebM, Ogg and WMV use one signature for sound and video.
function kindsOf(head: string): MediaKind[] {
  const at = (offset: number, ...texts: string[]): boolean =>
    texts.some((text) => head.startsWith(text, offset));

  if (at(0, "\xff\xd8\xff", "\x89PNG\r\n\x1a\n", "GIF87a", "GIF89a")) {
    return ["image"];
  }
  if (at(0, "RIFF", "RF64")) {
    if (at(8, "WEBP")) return ["image"];
    if (at(8, "WAVE")) return ["audio"];
    if (at(8, "AVI ")) return ["video"];
  }
  if (at(0, "\0") && at(4, "ftyp")) {
    const isImage = at(8, "hei", "hev", "mif1", "msf1", "avif", "avis");
    return isImage ? ["image"] : ["audio", "video"];
  }
  if (at(0, "fLaC") || (at(0, "FORM") && at(8, "AIFF", "AIFC"))) {
    return ["audio"];
  }
  if (at(0, "ID3\x02", "ID3\x03", "ID3\x04") || isAudioFrame(head)) {
    return ["audio"];
  }
  if (at(0, "OggS", "\x1a\x45\xdf\xa3", "\x30\x26\xb2\x75\x8e\x66\xcf\x11")) {
    return ["audio", "video"];
  }
  // MOV without ftyp, FLV and MPEG.
  if (at(4, "moov", "mdat")) return ["video"];
  if (at(0, "\0") && at(4, "wide", "free", "skip")) return ["video"];
  if (at(0, "FLV\x01", "\0\0\x01\xb3", "\0\0\x01\xba")) return ["video"];
  return [];
}

// An MP3 or AAC file without a tag starts with a frame: eleven set bits, then
// fields that can't have every value. Layer I is left out, because a UTF-16 text
// file starts with the same FF FE.
function isAudioFrame(head: string): boolean {
  const [sync = 0, second = 0, third = 0] = Buffer.from(head, "latin1");
  if (sync !== 0xff) return false;
  if ((second & 0xf6) === 0xf0) return true; // AAC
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

// The kind a mime type names, or null when it isn't image, audio or video.
export function mediaKind(mimeType: string): MediaKind | null {
  const kind = /^(image|audio|video)\/[\w.+-]+$/i.exec(mimeType)?.[1];
  return (kind?.toLowerCase() as MediaKind | undefined) ?? null;
}

// Refuses a file that doesn't start like the media it is said to be, so a wrong
// path or mime type can't send some other file to a provider.
export async function assertMediaFile(
  filePath: string,
  mimeType: string,
): Promise<void> {
  const file = await open(filePath, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(16), 0, 16, 0);
    const kind = mediaKind(mimeType);
    if (
      !kind ||
      !kindsOf(buffer.toString("latin1", 0, bytesRead)).includes(kind)
    ) {
      throw new Error(
        `${filePath} is not ${kind ?? "media"} data in a supported format. Nothing was sent.`,
      );
    }
  } finally {
    await file.close();
  }
}
