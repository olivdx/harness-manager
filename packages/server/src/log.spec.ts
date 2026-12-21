import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachLogFile } from "./log.js";

let dir: string;
let realWrite: typeof process.stderr.write;
/** What reached the stderr write that was in place before attachLogFile (a stub, so the test output stays clean). */
let passed: string[];
const detachers: Array<() => void> = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "harness-log-"));
  passed = [];
  realWrite = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    passed.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    const cb = rest.find((x) => typeof x === "function") as (() => void) | undefined;
    cb?.();
    return true;
  }) as typeof process.stderr.write;
});

afterEach(() => {
  for (const d of detachers.splice(0)) d();
  process.stderr.write = realWrite;
  rmSync(dir, { recursive: true, force: true });
});

function attach(file: string, maxBytes?: number): () => void {
  const detach = maxBytes === undefined ? attachLogFile(file) : attachLogFile(file, maxBytes);
  detachers.push(detach);
  return detach;
}

/** A 60-byte line: 59 copies of `c` and a newline. */
const line = (c: string) => `${c.repeat(59)}\n`;
const read = (f: string) => readFileSync(f, "utf8");

describe("attachLogFile", () => {
  it("creates the log directory", () => {
    const file = path.join(dir, "logs", "nested", "harness-server.log");
    attach(file);
    expect(existsSync(path.dirname(file))).toBe(true);
  });

  it("tees stderr into the file and still writes to stderr", () => {
    const file = path.join(dir, "harness-server.log");
    attach(file);
    let called = false;
    expect(process.stderr.write("hello\n", () => (called = true))).toBe(true);
    process.stderr.write(Buffer.from("bytes too\n"));
    expect(read(file)).toBe("hello\nbytes too\n");
    expect(passed).toEqual(["hello\n", "bytes too\n"]);
    expect(called).toBe(true);
  });

  it("rotates to file.1 before a write that would exceed maxBytes, keeping one old copy", () => {
    const file = path.join(dir, "harness-server.log");
    attach(file, 100);
    process.stderr.write(line("a"));
    process.stderr.write(line("b"));
    // 60 + 60 > 100: the first line moved to file.1, the second starts a new file.
    expect(read(`${file}.1`)).toBe(line("a"));
    expect(read(file)).toBe(line("b"));
    process.stderr.write(line("c"));
    // The older copy is replaced: file.1 holds the previous file, file the last line.
    expect(read(`${file}.1`)).toBe(line("b"));
    expect(read(file)).toBe(line("c"));
    expect(passed).toEqual([line("a"), line("b"), line("c")]);
  });

  it("counts a log file left by an earlier run", () => {
    const file = path.join(dir, "harness-server.log");
    writeFileSync(file, "x".repeat(80));
    attach(file, 100);
    process.stderr.write(line("a"));
    expect(read(`${file}.1`)).toBe("x".repeat(80));
    expect(read(file)).toBe(line("a"));
  });

  it("detach restores process.stderr.write and stops writing to the file", () => {
    const file = path.join(dir, "harness-server.log");
    const before = process.stderr.write;
    const detach = attach(file);
    expect(process.stderr.write).not.toBe(before);
    process.stderr.write("kept\n");
    detach();
    expect(process.stderr.write).toBe(before);
    process.stderr.write("not kept\n");
    expect(read(file)).toBe("kept\n");
  });
});
