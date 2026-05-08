import { extname } from "node:path";

export type SupportedImageMime =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "image/gif"
  | "image/heic"
  | "image/heif";

const EXTENSION_TO_MIME: Record<string, SupportedImageMime> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".heif": "image/heif",
};

export function detectImageMimeType(
  filePath: string,
): SupportedImageMime | null {
  const ext = extname(filePath).toLowerCase();
  return EXTENSION_TO_MIME[ext] ?? null;
}

export const INLINE_IMAGE_THRESHOLD_BYTES = 18 * 1024 * 1024;
