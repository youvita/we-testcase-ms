import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "crypto";

/**
 * Encryption with a password a person chooses, for secrets in a file they
 * take away. Unlike lib/secret-box.ts it does not depend on this server's
 * key, so the file opens on another server too.
 *
 * AES-256-GCM with a scrypt key: slow on purpose, since whoever has the file
 * can try passwords offline. Stored form: `p1:<salt>:<iv>:<tag>:<ciphertext>`,
 * each part base64.
 */

const VERSION = "p1";
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Normalized: the same password can be typed as different code points.
    scrypt(password.normalize("NFKC"), salt, 32, COST, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export async function sealWithPassword(plaintext: string, password: string): Promise<string> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", await deriveKey(password, salt), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, ...[salt, iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64"))].join(":");
}

/** Null when it cannot be opened: wrong password, or the text was changed. */
export async function openWithPassword(sealed: string, password: string): Promise<string | null> {
  const [version, ...parts] = sealed.split(":");
  const [salt, iv, tag, ciphertext] = parts.map((part) => Buffer.from(part, "base64"));
  if (version !== VERSION || !salt || !iv || !ciphertext || tag?.length !== 16) return null;
  const key = await deriveKey(password, salt);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
