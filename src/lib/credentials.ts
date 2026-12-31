import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { resolvePath } from "./paths.js";

export interface Credentials {
  GEMINI_API_KEY?: string;
  GCP_PROJECT_ID?: string;
  GCP_LOCATION?: string;
  OPENAI_API_KEY?: string;
}

export function configDir(): string {
  return resolvePath(process.env.MULTIMODAL_MCP_HOME || "~/.multimodal-mcp");
}

export function credentialsPath(): string {
  return resolve(configDir(), "credentials.enc");
}

function keyFilePath(): string {
  return resolve(configDir(), "key");
}

const FORMAT_VERSION = 2;
const SCRYPT_N_V2 = 2 ** 16;
const SCRYPT_N_V1 = 16384;
const SCRYPT_MAXMEM = 128 * 1024 * 1024; // N=2^16 needs ~64 MB, above the 32 MB default

const KEY_BYTES = 32;

function deriveKey(salt: Buffer, scryptN: number): Buffer {
  const passphrase = process.env.MULTIMODAL_MCP_PASSPHRASE;
  if (passphrase) {
    return scryptSync(passphrase, salt, KEY_BYTES, {
      N: scryptN,
      r: 8,
      p: 1,
      maxmem: SCRYPT_MAXMEM,
    });
  }
  return readFileSync(keyFilePath());
}

function tempPath(path: string): string {
  return `${path}.${process.pid}.tmp`;
}

function ensureKeyFile(): void {
  const keyPath = keyFilePath();
  if (existsSync(keyPath)) {
    if (readFileSync(keyPath).length === KEY_BYTES) return;
    rmSync(keyPath);
  }
  const temp = tempPath(keyPath);
  writeFileSync(temp, randomBytes(KEY_BYTES), { mode: 0o600 });
  try {
    linkSync(temp, keyPath);
  } catch {
    // Another process won, or the file system has no hard links.
    if (!existsSync(keyPath)) renameSync(temp, keyPath);
  }
  rmSync(temp, { force: true });
}

function encrypt(plaintext: string): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    deriveKey(salt, SCRYPT_N_V2),
    iv,
  );
  const data = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([
    Buffer.from([FORMAT_VERSION]),
    salt,
    iv,
    cipher.getAuthTag(),
    data,
  ]);
}

function decryptAt(buf: Buffer, offset: number, scryptN: number): string {
  const salt = buf.subarray(offset, offset + 16);
  const iv = buf.subarray(offset + 16, offset + 28);
  const tag = buf.subarray(offset + 28, offset + 44);
  const data = buf.subarray(offset + 44);
  const decipher = createDecipheriv(
    "aes-256-gcm",
    deriveKey(salt, scryptN),
    iv,
  );
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    "utf8",
  );
}

function decrypt(buf: Buffer): string {
  if (buf[0] === FORMAT_VERSION) {
    try {
      return decryptAt(buf, 1, SCRYPT_N_V2);
    } catch {}
  }
  return decryptAt(buf, 0, SCRYPT_N_V1);
}

export function saveCredentials(creds: Credentials): void {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  if (!process.env.MULTIMODAL_MCP_PASSPHRASE) ensureKeyFile();
  const temp = tempPath(credentialsPath());
  writeFileSync(temp, encrypt(JSON.stringify(creds)), { mode: 0o600 });
  renameSync(temp, credentialsPath());
}

export function loadStoredCredentials(): Credentials {
  const path = credentialsPath();
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(decrypt(readFileSync(path)));
  } catch {
    throw new Error(
      `Could not decrypt ${path}. If you set MULTIMODAL_MCP_PASSPHRASE, check it matches the one used at login; otherwise the local key may be missing. Re-run \`multimodal-mcp login\`.`,
    );
  }
}

export function clearCredentials(): void {
  rmSync(credentialsPath(), { force: true });
}
