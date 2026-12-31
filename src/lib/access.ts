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

// Which paths a tool argument may name. Folders from the user's own settings
// (MULTIMODAL_MCP_HOME, MULTIMODAL_MCP_OUTPUT_DIR) don't come through here.

// Under the MULTIMODAL_MCP_OUTPUT_DIR override, else ~/.multimodal-mcp. Never the
// package dir: that lands in an unwritable node_modules on a published install
// and is wiped on reinstall.
export function defaultOutputDir(subdir: string): string {
  const root = process.env.MULTIMODAL_MCP_OUTPUT_DIR || "~/.multimodal-mcp";
  return resolvePath(join(root, subdir));
}

// The folders in MULTIMODAL_MCP_ALLOWED_DIRS (separated like PATH), or null
// when it is not set and any local path will do.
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

// The path with every link in it followed. A part that doesn't exist yet (a new
// output folder) is kept as written.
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

// The absolute form of a path given to a tool, with links followed when folders
// are set. Throws when it is outside them, or on a network share that isn't one
// of them: only opening `\\host\share` makes Windows sign in to that host.
export async function permittedPath(input: string): Promise<string> {
  const path = resolvePath(input);
  const dirs = allowedDirs();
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
  // What the tools save by default can always be read back.
  const saved = ["images", "videos"].map(defaultOutputDir);
  for (const dir of [...dirs, ...saved]) {
    const realDir = await realPath(dir).catch(() => null);
    if (realDir && contains(realDir, real)) return real;
  }
  throw new Error(
    `Path refused: ${path} is outside the folders in MULTIMODAL_MCP_ALLOWED_DIRS.`,
  );
}

// The same for a file to read. `label` starts the error, e.g. "Image file".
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
