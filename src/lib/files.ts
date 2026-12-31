import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

function viaTempFile(
  path: string,
  data: string | Buffer,
  putInPlace: (temp: string) => void,
): void {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, data, { mode: 0o600 });
    putInPlace(temp);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function replaceFile(path: string, data: string | Buffer): void {
  viaTempFile(path, data, (temp) => renameSync(temp, path));
}

export function createFileIfAbsent(path: string, data: string | Buffer): void {
  viaTempFile(path, data, (temp) => {
    try {
      linkSync(temp, path);
    } catch {
      // Another process won, or the file system has no hard links.
      if (!existsSync(path)) renameSync(temp, path);
    }
  });
}
