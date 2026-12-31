import { lstat, realpath, stat } from "node:fs/promises";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
} from "node:path";
import { resolvePath } from "./paths.js";

export function defaultOutputDir(subdir: string): string {
  const root = process.env.MULTIMODAL_MCP_OUTPUT_DIR || "~/.multimodal-mcp";
  return resolvePath(join(root, subdir));
}

function allowedDirs(): string[] | null {
  const raw = process.env.MULTIMODAL_MCP_ALLOWED_DIRS;
  if (!raw) return null;
  return raw
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter(Boolean)
    .map(resolvePath);
}

function contains(dir: string, path: string): boolean {
  const rest = relative(dir, path);
  return !/^\.\.($|[/\\])/.test(rest) && !isAbsolute(rest);
}

async function realPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    const isLink = await lstat(path).then(
      () => true,
      () => false,
    );
    if (isLink || parent === path) throw error;
    return join(await realPath(parent), basename(path));
  }
}

export async function permittedPath(input: string): Promise<string> {
  const path = resolvePath(input);
  const dirs = allowedDirs();
  // Just opening `\\host\share` makes Windows sign in to that host.
  if (
    process.platform === "win32" &&
    path.startsWith("\\\\") &&
    !dirs?.some((dir) => contains(dir, path))
  ) {
    throw new Error(
      `Network path refused: ${path}. To allow a share, add it to MULTIMODAL_MCP_ALLOWED_DIRS.`,
    );
  }
  if (!dirs) return path;
  const real = await realPath(path);
  const saved = ["images", "videos"].map(defaultOutputDir);
  for (const dir of [...dirs, ...saved]) {
    const realDir = await realPath(dir).catch(() => null);
    if (realDir && contains(realDir, real)) return real;
  }
  throw new Error(
    `Path refused: ${path} is outside the folders in MULTIMODAL_MCP_ALLOWED_DIRS.`,
  );
}

export async function permittedFile(
  input: string,
  label: string,
): Promise<string> {
  const path = await permittedPath(input);
  const file = await stat(path).catch(() => null);
  if (!file) throw new Error(`${label} not found: ${path}`);
  if (!file.isFile())
    throw new Error(`${label} is not a regular file: ${path}`);
  return path;
}
