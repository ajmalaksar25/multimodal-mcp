import { extname } from "node:path";

export type SupportedAudioMime =
  | "audio/wav"
  | "audio/mpeg"
  | "audio/aiff"
  | "audio/aac"
  | "audio/ogg"
  | "audio/flac"
  | "audio/mp4";

const EXTENSION_TO_MIME: Record<string, SupportedAudioMime> = {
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
};

export function detectAudioMimeType(
  filePath: string,
): SupportedAudioMime | null {
  const ext = extname(filePath).toLowerCase();
  return EXTENSION_TO_MIME[ext] ?? null;
}

// Inline base64 below this; uploads via Files API above. The Gemini API
// accepts ~20 MB inline; we leave headroom for the prompt and request envelope.
export const INLINE_AUDIO_THRESHOLD_BYTES = 18 * 1024 * 1024;
