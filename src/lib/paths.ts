import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Absolute form of a user-given path. Tool arguments and MCP `env` blocks never
// pass through a shell, so a leading ~ has to be expanded here.
export function resolvePath(path: string): string {
  return resolve(path.replace(/^~(?=$|[/\\])/, () => homedir()));
}

// True when the module is the script node was started with. npm's bin is a
// symlink on macOS/Linux, so argv[1] must be resolved before comparing.
export function isEntryPoint(moduleUrl: string): boolean {
  const script = process.argv[1];
  return (
    script !== undefined &&
    existsSync(script) &&
    realpathSync(script) === fileURLToPath(moduleUrl)
  );
}
