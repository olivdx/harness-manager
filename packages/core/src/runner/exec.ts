import { spawn } from "node:child_process";
import treeKill from "tree-kill";

export const TAIL_BYTES = 65536;
const KILL_GRACE_MS = 2000;

/** Keeps the last `maxBytes` bytes pushed to it. */
export class TailBuffer {
  private buf: Buffer = Buffer.alloc(0);

  constructor(private readonly maxBytes: number) {}

  push(chunk: Buffer): void {
    const next = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    this.buf = next.length > this.maxBytes ? Buffer.from(next.subarray(next.length - this.maxBytes)) : next;
  }

  toString(): string {
    let start = 0;
    // Skip leading UTF-8 continuation bytes (10xxxxxx) left by the front trim.
    while (start < this.buf.length && (this.buf[start]! & 0xc0) === 0x80) start++;
    return this.buf.subarray(start).toString("utf8");
  }
}

export function lastLines(text: string, n: number): string {
  return text.split("\n").slice(-n).join("\n");
}

export interface ExecOptions {
  command: string;
  cwd: string;
  shell: string | null;
  timeoutSec: number;
}

export interface ExecResult {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
}

/**
 * Runs a shell command. Never inherits stdin/stdout (the harness's own stdio is the MCP
 * stream). Spawn failures reject; non-zero exit resolves normally.
 */
export function execCommand(opts: ExecOptions): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const stdout = new TailBuffer(TAIL_BYTES);
    const stderr = new TailBuffer(TAIL_BYTES);
    let timedOut = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let graceTimer: NodeJS.Timeout | undefined;

    const child = spawn(opts.command, {
      cwd: opts.cwd,
      shell: opts.shell ?? true,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: process.env,
    });

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      resolve({
        exitCode,
        timedOut,
        durationMs: Date.now() - start,
        stdoutTail: stdout.toString(),
        stderrTail: stderr.toString(),
      });
    };

    child.stdout?.on("data", (c: Buffer) => stdout.push(c));
    child.stderr?.on("data", (c: Buffer) => stderr.push(c));
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      reject(err);
    });
    child.on("close", (code) => finish(code));

    timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) treeKill(child.pid, "SIGKILL", () => undefined);
      graceTimer = setTimeout(() => finish(null), KILL_GRACE_MS);
    }, opts.timeoutSec * 1000);
  });
}
