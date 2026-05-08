import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(moduleDir, "..", "..");

export async function resolveOutputDir(
  override: string | undefined,
  fallbackSubdir: string,
): Promise<string> {
  const dir =
    override !== undefined
      ? isAbsolute(override)
        ? override
        : resolve(process.cwd(), override)
      : resolve(packageRoot, ".multimodal-mcp", fallbackSubdir);
  await mkdir(dir, { recursive: true });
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
  };
  return map[mimeType] ?? ".bin";
}
