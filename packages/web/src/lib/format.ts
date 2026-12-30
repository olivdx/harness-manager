// Small display formatters shared by the dashboard pages.

import type { DiffStat, IsoDate, TaskProgress } from "./api";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** "just now", "42s ago", "5m ago", "3h ago", "2d ago"; "—" for an unparseable date. */
export function relativeTime(iso: IsoDate, now: Date | number = Date.now()): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "—";
  const ms = (typeof now === "number" ? now : now.getTime()) - at;
  if (ms < 10 * SECOND) return "just now";
  if (ms < MINUTE) return `${Math.floor(ms / SECOND)}s ago`;
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ago`;
  return `${Math.floor(ms / DAY)}d ago`;
}

/** "850ms", "4.2s", "42s", "2m 05s", "1h 03m"; "—" for null or a negative value. */
export function duration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < SECOND) return `${Math.round(ms)}ms`;
  if (ms < 10 * SECOND) return `${(Math.floor(ms / 100) / 10).toFixed(1)}s`;
  if (ms < MINUTE) return `${Math.floor(ms / SECOND)}s`;
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m ${pad2(Math.floor((ms % MINUTE) / SECOND))}s`;
  return `${Math.floor(ms / HOUR)}h ${pad2(Math.floor((ms % HOUR) / MINUTE))}m`;
}

/** "+12 −3" (insertions, then deletions after a U+2212 minus sign); "—" when there is no diff. */
export function diffText(stat: DiffStat | null): string {
  if (!stat) return "—";
  return `+${stat.insertions} \u2212${stat.deletions}`;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** "3 commits · 12 files · changed 40s ago", or "No changes yet". */
export function progressText(p: TaskProgress, now?: Date | number): string {
  if (p.commits === 0 && p.files === 0) return "No changes yet";
  const parts = [count(p.commits, "commit"), count(p.files, "file")];
  if (p.changedAt) parts.push(`changed ${relativeTime(p.changedAt, now)}`);
  return parts.join(" · ");
}

/** The first 7 characters of a commit SHA. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** "160 B", "12 KB", "1.5 MB". */
export function byteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Last segment of a path, `/` or `\` separated, ignoring a trailing separator: a worktree's folder name. */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
