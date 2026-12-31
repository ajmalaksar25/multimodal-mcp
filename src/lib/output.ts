import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultOutputDir, permittedPath } from "./access.js";

export async function resolveOutputDir(
  override: string | undefined,
  fallbackSubdir: string,
): Promise<string> {
  const dir =
    override === undefined
      ? defaultOutputDir(fallbackSubdir)
      : await permittedPath(override);
  await mkdir(dir, { recursive: true });
  // Surface an unwritable directory now, not after the image has been paid for.
  // Only writing tells: Windows reports a read-only folder as writable.
  const probe = join(dir, `.${randomUUID()}`);
  await writeFile(probe, "", { flag: "wx" });
  await rm(probe);
  return dir;
}

export function timestampedFilename(extension: string, index?: number): string {
  const now = new Date();
  const stamp =
    now.getFullYear().toString() +
    String(now.getMonth() + 1).padStart(2, "0") +
    String(now.getDate()).padStart(2, "0") +
    "-" +
    String(now.getHours()).padStart(2, "0") +
    String(now.getMinutes()).padStart(2, "0") +
    String(now.getSeconds()).padStart(2, "0");
  const random = Math.random().toString(36).slice(2, 8);
  const idx = index !== undefined ? `-${index}` : "";
  const ext = extension.startsWith(".") ? extension : `.${extension}`;
  return `${stamp}-${random}${idx}${ext}`;
}

export function extensionFromMime(mimeType: string): string {
  const map: Record<string, string> = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "video/quicktime": ".mov",
  };
  return map[mimeType] ?? ".bin";
}
