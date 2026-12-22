import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

function sizeOf(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

function toBuffer(chunk: unknown, encoding: unknown): Buffer {
  if (typeof chunk === "string") return Buffer.from(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8");
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return Buffer.from(String(chunk), "utf8");
}

/**
 * Tees everything written to `process.stderr` into `file` (the hidden server has no console).
 * Before a write that would take the file past `maxBytes`, the file is renamed to `file.1`
 * (replacing an older copy) and a new file is started. Every line in the file starts with an ISO
 * timestamp (stderr itself is unchanged); a chunk may hold several lines or end mid-line, and the rest
 * of a line continues without a second stamp. Returns a function that detaches the tee.
 */
export function attachLogFile(file: string, maxBytes = DEFAULT_MAX_BYTES, now: () => Date = () => new Date()): () => void {
  mkdirSync(path.dirname(file), { recursive: true });
  let size = sizeOf(file);
  const original = process.stderr.write;
  let atLineStart = true;

  /** Stamps the start of every line in `text`; remembers whether the chunk ended on a newline. */
  function stamp(text: string): string {
    if (text.length === 0) return text;
    const prefix = `${now().toISOString()} `;
    let out = "";
    for (const part of text.split(/(?<=\n)/)) {
      if (atLineStart) out += prefix;
      out += part;
      atLineStart = part.endsWith("\n");
    }
    return out;
  }

  function append(data: Buffer): void {
    if (size > 0 && size + data.length > maxBytes) {
      try {
        rmSync(`${file}.1`, { force: true });
        renameSync(file, `${file}.1`);
        size = 0;
      } catch {
        // e.g. file.1 is open in a viewer: keep appending to the current file rather than lose lines.
      }
    }
    appendFileSync(file, data);
    size += data.length;
  }

  const tee = function (...args: unknown[]): boolean {
    try {
      append(Buffer.from(stamp(toBuffer(args[0], args[1]).toString("utf8")), "utf8"));
    } catch {
      // The log file must never break stderr itself.
    }
    return (original as (...a: unknown[]) => boolean).apply(process.stderr, args);
  } as typeof process.stderr.write;

  process.stderr.write = tee;
  return () => {
    if (process.stderr.write === tee) process.stderr.write = original;
  };
}
