import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backup, backupFileName, DUMP_COMMAND } from "./backup.js";

const NOW = new Date(2026, 11, 21, 16, 5); // local time: harness-20261221-1605.sql.gz
const node = (code: string): string[] => [process.execPath, "-e", code];
const DUMP = "-- PostgreSQL database dump\n" + "CREATE TABLE t (id int);\n".repeat(50);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-backup-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("backup", () => {
  it("dumps inside the container with the container's own POSTGRES_USER / POSTGRES_DB", () => {
    expect(DUMP_COMMAND.slice(0, 7)).toEqual(["docker", "compose", "exec", "-T", "harness-postgres", "sh", "-c"]);
    const script = DUMP_COMMAND[7]!;
    expect(script).toContain('pg_dump -U "$POSTGRES_USER"');
    expect(script).toContain('"$POSTGRES_DB"');
    expect(script).toContain("--clean --if-exists");
    expect(DUMP_COMMAND.join(" ")).not.toMatch(/-U harness\b/);
  });

  it("writes the gzipped dump to backups/harness-YYYYMMDD-HHmm.sql.gz", async () => {
    const r = await backup({ dir, now: NOW, command: node(`process.stdout.write(${JSON.stringify(DUMP)})`) });
    expect(r.file).toBe(join(dir, "harness-20261221-1605.sql.gz"));
    expect(backupFileName(NOW)).toBe("harness-20261221-1605.sql.gz");
    expect(gunzipSync(readFileSync(r.file)).toString()).toBe(DUMP);
    expect(r.size).toBe(statSync(r.file).size);
  });

  it("a missing docker binary fails cleanly: rejects, leaves no file, no unhandled rejection", async () => {
    const err = await backup({ dir, now: NOW, command: ["harness-no-such-docker-binary"] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/ENOENT|not found|spawn/i);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a dump that exits non-zero leaves no file", async () => {
    const err = await backup({ dir, now: NOW, command: node("process.stdout.write('partial'); process.exit(3)") }).catch(
      (e: unknown) => e,
    );
    expect((err as Error).message).toContain("exited with code 3");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("an empty dump leaves no file", async () => {
    const err = await backup({ dir, now: NOW, command: node("") }).catch((e: unknown) => e);
    expect((err as Error).message).toContain("empty");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("never overwrites: a second backup in the same minute fails and the first stays intact", async () => {
    const first = await backup({ dir, now: NOW, command: node(`process.stdout.write(${JSON.stringify(DUMP)})`) });
    const before = readFileSync(first.file);
    const err = await backup({ dir, now: NOW, command: node("process.stdout.write('x'.repeat(10000))") }).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/already exists/);
    expect(readFileSync(first.file).equals(before)).toBe(true);
    expect(gunzipSync(readFileSync(first.file)).toString()).toBe(DUMP);
  });

  it("does not delete a same-named file it did not create, even when that file is not a backup", async () => {
    const file = join(dir, backupFileName(NOW));
    writeFileSync(file, "someone else's file");
    await expect(backup({ dir, now: NOW, command: ["harness-no-such-docker-binary"] })).rejects.toThrow(/already exists/);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("someone else's file");
  });
});
