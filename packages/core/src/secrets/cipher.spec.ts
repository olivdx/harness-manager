import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SecretCipher, defaultSecretKeyFile } from "./cipher.js";

let dir: string;
let keyFile: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "hm-key-"));
  keyFile = path.join(dir, "nested", "secret.key");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("defaultSecretKeyFile", () => {
  it("is HARNESS_SECRET_KEY_FILE, else ~/.harness/secret.key", () => {
    vi.stubEnv("HARNESS_SECRET_KEY_FILE", "");
    expect(defaultSecretKeyFile()).toBe(path.join(os.homedir(), ".harness", "secret.key"));
    vi.stubEnv("HARNESS_SECRET_KEY_FILE", keyFile);
    expect(defaultSecretKeyFile()).toBe(path.resolve(keyFile));
  });
});

describe("SecretCipher", () => {
  it.each(["made-up-token", "-----BEGIN-----\r\nđường\n-----END-----\n"])("round-trips %j", async (value) => {
    const cipher = new SecretCipher(keyFile);
    const sealed = await cipher.seal("A", value);
    expect(JSON.stringify(sealed)).not.toContain(value);
    expect(await cipher.open("A", sealed)).toBe(value);
    expect(await new SecretCipher(keyFile).open("A", sealed)).toBe(value);
  });

  it("creates the missing folder and leaves only the key file there", async () => {
    await new SecretCipher(keyFile).seal("A", "v");
    expect(await fs.readdir(path.dirname(keyFile))).toEqual(["secret.key"]);
    expect(Buffer.from(await fs.readFile(keyFile, "utf8"), "base64")).toHaveLength(32);
  });

  it("never seals one value the same way twice", async () => {
    const cipher = new SecretCipher(keyFile);
    const [a, b] = [await cipher.seal("A", "v"), await cipher.seal("A", "v")];
    expect(a.keyId).toBe(b.keyId);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext + a.tag).not.toBe(b.ciphertext + b.tag);
  });

  it("opens nothing under another name, after tampering, or with another or missing key", async () => {
    const cipher = new SecretCipher(keyFile);
    const sealed = await cipher.seal("A", "made-up-token");
    expect(await cipher.open("B", sealed)).toBeNull();
    const bytes = Buffer.from(sealed.ciphertext, "base64");
    bytes[0]! ^= 1;
    expect(await cipher.open("A", { ...sealed, ciphertext: bytes.toString("base64") })).toBeNull();
    expect(await cipher.open("A", { ...sealed, tag: sealed.tag.slice(0, 8) })).toBeNull();

    const other = new SecretCipher(path.join(dir, "other.key"));
    expect(await other.open("A", sealed)).toBeNull();
    await other.seal("A", "x");
    expect(await other.open("A", sealed)).toBeNull();
  });

  it("currentKeyId never creates the file", async () => {
    const cipher = new SecretCipher(keyFile);
    expect(await cipher.currentKeyId()).toBeNull();
    await expect(fs.access(keyFile)).rejects.toThrow();
    const sealed = await cipher.seal("A", "v");
    expect(sealed.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(await cipher.currentKeyId()).toBe(sealed.keyId);
  });

  it("first seals at the same time share one key", async () => {
    const ciphers = Array.from({ length: 6 }, () => new SecretCipher(keyFile));
    const sealed = await Promise.all(ciphers.map((c, i) => c.seal("A", `v${i}`)));
    expect(new Set(sealed.map((s) => s.keyId)).size).toBe(1);
    for (const [i, s] of sealed.entries()) expect(await ciphers[0]!.open("A", s)).toBe(`v${i}`);
  });

  it("a key file that cannot be read: no current key, a clear error to seal, and open rejects", async () => {
    const sealed = await new SecretCipher(keyFile).seal("A", "v");
    const folder = path.join(dir, "is-a-folder");
    await fs.mkdir(folder);
    const cipher = new SecretCipher(folder);
    expect(await cipher.currentKeyId()).toBeNull();
    await expect(cipher.seal("A", "v")).rejects.toMatchObject({ code: "INVALID_STATE", why: expect.stringContaining(folder) });
    // Not null: a caller that masks output must know that it could not load the value.
    await expect(cipher.open("A", sealed)).rejects.toMatchObject({ code: "EISDIR" });
  });

  it("refuses an invalid key file and leaves it unchanged", async () => {
    await fs.mkdir(path.dirname(keyFile), { recursive: true });
    await fs.writeFile(keyFile, "not a key");
    const cipher = new SecretCipher(keyFile);
    await expect(cipher.seal("A", "made-up-token")).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(await cipher.currentKeyId()).toBeNull();
    expect(await fs.readFile(keyFile, "utf8")).toBe("not a key");
  });
});
