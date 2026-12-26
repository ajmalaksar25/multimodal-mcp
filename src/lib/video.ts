import { extensionOf, isYouTubeUrl } from "./paths.js";

export type SupportedVideoMime =
  | "video/mp4"
  | "video/mpeg"
  | "video/quicktime"
  | "video/x-msvideo"
  | "video/x-flv"
  | "video/webm"
  | "video/x-ms-wmv"
  | "video/3gpp";

const EXTENSION_TO_MIME: Record<string, SupportedVideoMime> = {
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

export function detectVideoMimeType(
  filePath: string,
): SupportedVideoMime | null {
  // Gemini takes a YouTube link as a video part.
  if (isYouTubeUrl(filePath)) return "video/mp4";
  const ext = extensionOf(filePath);
  return EXTENSION_TO_MIME[ext] ?? null;
}

// Inline limit is the Gemini request envelope (~20 MB). Videos rarely fit
// inline in practice, so most go through the Files API.
export const INLINE_VIDEO_THRESHOLD_BYTES = 18 * 1024 * 1024;

// Gemini transcodes/indexes uploaded video before it reaches ACTIVE — this
// can take well over a minute for longer clips. Use a generous timeout.
export const VIDEO_PROCESSING_TIMEOUT_MS = 15 * 60_000;
