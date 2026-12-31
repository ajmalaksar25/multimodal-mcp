import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function resolvePath(path: string): string {
  return resolve(path.replace(/^~(?=$|[/\\])/, () => homedir()));
}

export function isUrl(input: string): boolean {
  return /^https?:\/\//i.test(input);
}

export function isYouTubeUrl(input: string): boolean {
  return /^https?:\/\/((www|m)\.)?(youtube\.com|youtu\.be)\//i.test(input);
}

export function extensionOf(input: string): string {
  return extname(isUrl(input) ? new URL(input).pathname : input).toLowerCase();
}

// npm's bin is a symlink on macOS/Linux, so argv[1] must be resolved before
// comparing.
export function isEntryPoint(moduleUrl: string): boolean {
  const script = process.argv[1];
  return (
    script !== undefined &&
    existsSync(script) &&
    realpathSync(script) === fileURLToPath(moduleUrl)
  );
}
