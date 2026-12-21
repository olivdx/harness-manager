import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { execCommand, lastLines, TailBuffer, TAIL_BYTES } from "./exec.js";

const base = mkdtempSync(join(tmpdir(), "hm-exec-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function script(name: string, js: string): string {
  const file = join(base, name);
  writeFileSync(file, js);
  return `node "${file}"`;
}
const run = (command: string, timeoutSec = 30, cwd = base) =>
  execCommand({ command, cwd, shell: null, timeoutSec });

async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 20; i++) {
    try {
      process.kill(pid, 0);
      await new Promise((res) => setTimeout(res, 100));
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ESRCH";
    }
  }
  return false;
}

describe("lastLines", () => {
  it("returns the last n lines", () => {
    expect(lastLines("a\nb\nc", 2)).toBe("b\nc");
    expect(lastLines("a\nb", 5)).toBe("a\nb");
  });
});

describe("TailBuffer", () => {
  it("keeps only the last bytes", () => {
    const b = new TailBuffer(4);
    b.push(Buffer.from("abc"));
    b.push(Buffer.from("defg"));
    expect(b.toString()).toBe("defg");
  });
  it("does not start with a broken multibyte sequence", () => {
    const b = new TailBuffer(3);
    b.push(Buffer.from("aạb")); // a(1) ạ(3) b(1) = 5 bytes -> last 3 bytes start mid-ạ
    expect(b.toString()).toBe("b");
  });
});

describe("execCommand", () => {
  it("captures exit 0 and stdout", async () => {
    const r = await run(`node -e "console.log('hi')"`);
    expect(r.exitCode).toBe(0);
    expect(r.timedOut).toBe(false);
    expect(r.stdoutTail.trim()).toBe("hi");
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
  });
  it("captures non-zero exit and stderr", async () => {
    const r = await run(`node -e "console.error('boom');process.exit(3)"`);
    expect(r.exitCode).toBe(3);
    expect(r.stderrTail).toContain("boom");
  });
  it("rejects when cwd does not exist", async () => {
    await expect(run(`node -e "1"`, 5, join(base, "missing"))).rejects.toBeInstanceOf(Error);
  });
  it("bounds a 1 MB output to the tail", async () => {
    const cmd = script(
      "big.js",
      `const line='x'.repeat(1023)+'\\n';for(let i=0;i<1024;i++)process.stdout.write(line);process.stdout.write('END-MARKER\\n');`,
    );
    const r = await run(cmd);
    expect(Buffer.byteLength(r.stdoutTail)).toBeLessThanOrEqual(TAIL_BYTES);
    expect(r.stdoutTail.trimEnd().endsWith("END-MARKER")).toBe(true);
  });
  it("works in a cwd with spaces and Vietnamese characters", async () => {
    const dir = join(base, "hm runner dự án-1");
    mkdirSync(dir);
    const r = await run(`node -e "console.log(process.cwd())"`, 30, dir);
    expect(r.exitCode).toBe(0);
    expect(r.stdoutTail.trim()).toBe(dir);
  });
  it("aborts on signal and kills the whole process tree", async () => {
    const cmd = script(
      "abort-tree.js",
      `const {spawn}=require('child_process');
const g=spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'});
process.stdout.write('GRANDCHILD='+g.pid+'\\n',()=>{setTimeout(()=>{},60000)});`,
    );
    const ac = new AbortController();
    const t0 = Date.now();
    const p = execCommand({ command: cmd, cwd: base, shell: null, timeoutSec: 60, signal: ac.signal });
    setTimeout(() => ac.abort(), 1000);
    const r = await p;
    expect(r.aborted).toBe(true);
    expect(r.timedOut).toBe(false);
    expect(Date.now() - t0).toBeLessThan(5000);
    const pid = Number(/GRANDCHILD=(\d+)/.exec(r.stdoutTail)?.[1]);
    expect(pid).toBeGreaterThan(0);
    expect(await gone(pid)).toBe(true);
  });

  it("does not start a command when the signal is already aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const marker = join(base, "never.txt");
    const r = await execCommand({
      command: `node -e "require('fs').writeFileSync('never.txt','x')"`,
      cwd: base,
      shell: null,
      timeoutSec: 30,
      signal: ac.signal,
    });
    expect(r.aborted).toBe(true);
    expect(r.exitCode).toBeNull();
    expect(existsSync(marker)).toBe(false);
  });

  it("times out and kills the whole process tree", async () => {
    const cmd = script(
      "tree.js",
      `const {spawn}=require('child_process');
const g=spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'});
process.stdout.write('GRANDCHILD='+g.pid+'\\n',()=>{setTimeout(()=>{},60000)});`,
    );
    const t0 = Date.now();
    const r = await run(cmd, 1);
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(5000);
    const pid = Number(/GRANDCHILD=(\d+)/.exec(r.stdoutTail)?.[1]);
    expect(pid).toBeGreaterThan(0);
    let gone = false;
    for (let i = 0; i < 20 && !gone; i++) {
      try {
        process.kill(pid, 0);
        await new Promise((res) => setTimeout(res, 100));
      } catch (e) {
        gone = (e as NodeJS.ErrnoException).code === "ESRCH";
      }
    }
    expect(gone).toBe(true);
  });
});
