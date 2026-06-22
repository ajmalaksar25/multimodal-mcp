import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

// Credentials are stored AES-256-GCM encrypted at rest. The key comes from
// MULTIMODAL_MCP_PASSPHRASE when set (key never touches disk — genuine at-rest
// confidentiality, and portable across machines). Without a passphrase, a local
// 0600 key file is used: that keeps secrets out of plaintext config/commits/syncs,
// but the key sits beside the ciphertext (and file modes are weak on Windows), so
// it is leak-prevention, not protection against someone who can read your home dir.

export interface Credentials {
  GEMINI_API_KEY?: string;
  GCP_PROJECT_ID?: string;
  GCP_LOCATION?: string;
}

export function configDir(): string {
  return process.env.MULTIMODAL_MCP_HOME ?? resolve(homedir(), ".multimodal-mcp");
}

export function credentialsPath(): string {
  return resolve(configDir(), "credentials.enc");
}

function keyFilePath(): string {
  return resolve(configDir(), "key");
}

function deriveKey(salt: Buffer): Buffer {
  const passphrase = process.env.MULTIMODAL_MCP_PASSPHRASE;
  if (passphrase) {
    return scryptSync(passphrase, salt, 32);
  }
  const keyPath = keyFilePath();
  if (existsSync(keyPath)) {
    return readFileSync(keyPath);
  }
  const key = randomBytes(32);
  mkdirSync(configDir(), { recursive: true });
  writeFileSync(keyPath, key, { mode: 0o600 });
  return key;
}

function encrypt(plaintext: string): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(salt), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([salt, iv, cipher.getAuthTag(), data]);
}

function decrypt(buf: Buffer): string {
  const salt = buf.subarray(0, 16);
  const iv = buf.subarray(16, 28);
  const tag = buf.subarray(28, 44);
  const data = buf.subarray(44);
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(salt), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function saveCredentials(creds: Credentials): void {
  mkdirSync(configDir(), { recursive: true });
  writeFileSync(credentialsPath(), encrypt(JSON.stringify(creds)), {
    mode: 0o600,
  });
}

// Returns {} when no store exists; throws a clear error if it can't be decrypted
// (wrong passphrase or corrupt file).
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
