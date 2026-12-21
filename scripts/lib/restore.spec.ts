import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LIVE_DB_COMMAND, parseRestoreArgs, restore, restoreCommand, type RestoreDeps } from "./restore.js";

let dir: string;
let good: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-restore-"));
  good = join(dir, "harness-20261221-1605.sql.gz");
  writeFileSync(good, gzipSync("-- dump\nSELECT 1;\n"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Fake runners that record every call in order; nothing reaches Docker or a database. */
function fakes(over: Partial<RestoreDeps> = {}) {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const deps: RestoreDeps = {
    liveDb: async () => {
      calls.push("liveDb");
      return "harness";
    },
    backup: async () => {
      calls.push("backup");
      return { file: "backups/harness-20261221-1606.sql.gz", size: 3467 };
    },
    psql: async (db, file) => {
      calls.push(`psql ${db} ${file}`);
      return 0;
    },
    log: (l) => out.push(l),
    error: (l) => err.push(l),
    ...over,
  };
  return { deps, calls, out, err };
}

describe("restore", () => {
  it("into the live database (no --db) takes a safety backup first and prints its path", async () => {
    const f = fakes();
    expect(await restore({ file: good }, f.deps)).toBe(0);
    expect(f.calls).toEqual(["liveDb", "backup", `psql harness ${good}`]);
    expect(f.out.join("\n")).toContain("backups/harness-20261221-1606.sql.gz");
  });

  it("aborts before psql when the safety backup fails", async () => {
    const f = fakes({
      backup: async () => {
        throw new Error("spawn docker ENOENT");
      },
    });
    expect(await restore({ file: good }, f.deps)).toBe(1);
    expect(f.calls).toEqual(["liveDb"]);
    expect(f.err.join("\n")).toMatch(/safety backup failed.*spawn docker ENOENT/);
    expect(f.err.join("\n")).toContain("nothing was restored");
  });

  it("an explicit --db naming the live database also takes the safety backup", async () => {
    const f = fakes();
    expect(await restore({ file: good, db: "harness" }, f.deps)).toBe(0);
    expect(f.calls).toEqual(["liveDb", "backup", `psql harness ${good}`]);
  });

  it("with --db <other> restores there without a backup", async () => {
    const f = fakes();
    expect(await restore({ file: good, db: "harness_restore_check" }, f.deps)).toBe(0);
    expect(f.calls).toEqual(["liveDb", `psql harness_restore_check ${good}`]);
    expect(f.out.join("\n")).toContain('into database "harness_restore_check"');
  });

  it("a corrupt gzip is rejected before anything else runs", async () => {
    const bad = join(dir, "bad.sql.gz");
    writeFileSync(bad, gzipSync("-- dump\n").subarray(0, 12));
    const f = fakes();
    expect(await restore({ file: bad }, f.deps)).toBe(1);
    expect(f.calls).toEqual([]);
    expect(f.err.join("\n")).toContain("not a valid gzip file");
  });

  it("a missing file is rejected before anything else runs", async () => {
    const f = fakes();
    expect(await restore({ file: join(dir, "nope.sql.gz") }, f.deps)).toBe(1);
    expect(f.calls).toEqual([]);
  });

  it("aborts when the live database name cannot be read (stack down)", async () => {
    const f = fakes({
      liveDb: async () => {
        throw new Error("service harness-postgres is not running");
      },
    });
    expect(await restore({ file: good, db: "harness_restore_check" }, f.deps)).toBe(1);
    expect(f.err.join("\n")).toContain("is not running");
  });

  it("reports a failing psql", async () => {
    const f = fakes({ psql: async () => 3 });
    expect(await restore({ file: good, db: "harness_restore_check" }, f.deps)).toBe(1);
    expect(f.err.join("\n")).toContain("psql exit code 3");
  });

  it("refuses --db values psql would read as a connection string or option", async () => {
    for (const db of ["dbname=harness", "postgresql:///harness", "postgres://u@h/harness", "-x", "a b", ""]) {
      const f = fakes();
      expect(await restore({ file: good, db }, f.deps)).toBe(1);
      expect(f.calls).toEqual([]);
      expect(f.err.join("\n")).toContain("invalid database name");
    }
  });

  it("accepts plain names", async () => {
    const f = fakes();
    expect(await restore({ file: good, db: "harness_restore_check" }, f.deps)).toBe(0);
    expect(f.calls).toContain(`psql harness_restore_check ${good}`);
  });
});

describe("commands", () => {
  it("psql runs in the container as $POSTGRES_USER; the target db is a positional argument", () => {
    const cmd = restoreCommand("harness_restore_check");
    expect(cmd.slice(0, 7)).toEqual(["docker", "compose", "exec", "-T", "harness-postgres", "sh", "-c"]);
    expect(cmd[7]).toContain('psql -U "$POSTGRES_USER"');
    expect(cmd[7]).toContain("ON_ERROR_STOP=1");
    expect(cmd[7]).toContain("--single-transaction");
    expect(cmd[7]).toContain('"$1"');
    expect(cmd.slice(8)).toEqual(["sh", "harness_restore_check"]);
  });

  it("the default target comes from the container's POSTGRES_DB (compose's HARNESS_PG_DB)", () => {
    expect(LIVE_DB_COMMAND.slice(0, 5)).toEqual(["docker", "compose", "exec", "-T", "harness-postgres"]);
    expect(LIVE_DB_COMMAND.join(" ")).toContain("$POSTGRES_DB");
  });
});

describe("parseRestoreArgs", () => {
  it("reads the file and an optional --db", () => {
    expect(parseRestoreArgs(["b.sql.gz"])).toEqual({ file: "b.sql.gz" });
    expect(parseRestoreArgs(["b.sql.gz", "--db", "scratch"])).toEqual({ file: "b.sql.gz", db: "scratch" });
    expect(parseRestoreArgs(["--db", "scratch", "b.sql.gz"])).toEqual({ file: "b.sql.gz", db: "scratch" });
  });

  it("returns null for a missing file or a --db without a name", () => {
    expect(parseRestoreArgs([])).toBeNull();
    expect(parseRestoreArgs(["b.sql.gz", "--db"])).toBeNull();
    expect(parseRestoreArgs(["b.sql.gz", "--db", ""])).toBeNull();
  });
});
