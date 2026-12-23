import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { HarnessError } from "../errors.js";

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** An encrypted value; `iv`, `tag` and `ciphertext` are base64. */
export interface Sealed {
  /** Which key sealed it: the first 16 hex digits of the key's SHA-256. */
  keyId: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

/** `HARNESS_SECRET_KEY_FILE`, else `~/.harness/secret.key`: outside the database and its backups. */
export function defaultSecretKeyFile(): string {
  const env = process.env.HARNESS_SECRET_KEY_FILE?.trim();
  return env ? path.resolve(env) : path.join(os.homedir(), ".harness", "secret.key");
}

function keyIdOf(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/**
 * Seals values with the key in `keyFile`. The key is created by the first `seal` and never replaced.
 * The file is read on every call, so a key put back in place works without a restart.
 */
export class SecretCipher {
  constructor(private readonly keyFile: string) {}

  /** The key's bytes; "missing" without a file, "invalid" when the file holds no key. */
  private async readKey(): Promise<Buffer | "missing" | "invalid"> {
    let text: string;
    try {
      text = (await fs.readFile(this.keyFile, "utf8")).trim();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return "missing";
      throw e;
    }
    const key = Buffer.from(text, "base64");
    // Buffer.from skips characters that are not base64: compare to refuse a damaged file.
    return key.length === KEY_BYTES && key.toString("base64") === text ? key : "invalid";
  }

  private async createKey(): Promise<void> {
    await fs.mkdir(path.dirname(this.keyFile), { recursive: true });
    const tmp = `${this.keyFile}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmp, randomBytes(KEY_BYTES).toString("base64"), { mode: 0o600, flag: "wx" });
      // link, unlike rename, fails when the target exists: another process may have created the key.
      await fs.link(tmp, this.keyFile);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    } finally {
      await fs.rm(tmp, { force: true });
    }
  }

  private unusable(why: string): HarnessError {
    return new HarnessError({
      code: "INVALID_STATE",
      error: "The secret key file is not usable",
      why,
      fix: "Make the file readable, restore it from your copy, or move it away to start with a new key; secrets saved with the old key must then be entered again.",
    });
  }

  /** Encrypts `value` for the secret `name`, creating the key file when there is none. */
  async seal(name: string, value: string): Promise<Sealed> {
    let key: Buffer | "missing" | "invalid";
    try {
      key = await this.readKey();
      if (key === "missing") {
        await this.createKey();
        key = await this.readKey();
      }
    } catch (e) {
      throw this.unusable(`${this.keyFile} cannot be read or created (${(e as NodeJS.ErrnoException).code ?? "unknown error"}).`);
    }
    if (typeof key === "string") throw this.unusable(`${this.keyFile} does not hold a 32-byte key in base64.`);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES }).setAAD(Buffer.from(name, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return {
      keyId: keyIdOf(key),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    };
  }

  /**
   * The value, or null when it cannot be opened: no key, another key, another name, or changed data.
   * Rejects when the key file is there but cannot be read, so that masking withholds the output.
   */
  async open(name: string, sealed: Sealed): Promise<string | null> {
    const key = await this.readKey();
    if (typeof key === "string" || keyIdOf(key) !== sealed.keyId) return null;
    try {
      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(sealed.iv, "base64"), { authTagLength: TAG_BYTES })
        .setAAD(Buffer.from(name, "utf8"))
        .setAuthTag(Buffer.from(sealed.tag, "base64"));
      return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "base64")), decipher.final()]).toString("utf8");
    } catch {
      return null;
    }
  }

  /** The id of the key in place, or null without a usable one. Never creates the file, never rejects. */
  async currentKeyId(): Promise<string | null> {
    const key = await this.readKey().catch(() => "invalid" as const);
    return typeof key === "string" ? null : keyIdOf(key);
  }
}
