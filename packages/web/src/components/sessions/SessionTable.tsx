import Link from "next/link";
import type { Session } from "@/lib/api";
import { folderName, relativeTime, shortSha } from "@/lib/format";
import { Card } from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { StatusPill } from "@/components/ui/StatusPill";

function columns(now: number): Array<Column<Session>> {
  return [
    {
      key: "session",
      header: "Session",
      render: (s) => (
        <Link
          href={`/sessions/${encodeURIComponent(s.id)}`}
          title={s.worktreePath}
          className="block max-w-56 truncate font-medium text-fg transition-colors hover:text-accent"
        >
          {folderName(s.worktreePath)}
        </Link>
      ),
    },
    {
      key: "branch",
      header: "Branch",
      render: (s) => (
        <span className="block max-w-48 truncate font-mono text-[12px] text-fg/80" title={s.branch}>
          {s.branch}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (s) => (
        <span className="flex items-center gap-1.5">
          <StatusPill kind="session" value={s.status} />
          {s.forceReason ? (
            <span className="text-[11px] font-medium text-amber" title={s.forceReason}>
              Forced
            </span>
          ) : null}
        </span>
      ),
    },
    { key: "started", header: "Started", render: (s) => <span className="text-fg/80">{relativeTime(s.startedAt, now)}</span> },
    {
      key: "ended",
      header: "Ended",
      render: (s) =>
        s.endedAt ? (
          <span className="text-fg/80">{relativeTime(s.endedAt, now)}</span>
        ) : (
          <span className="text-muted">Seen {relativeTime(s.lastSeenAt, now)}</span>
        ),
    },
    {
      key: "commits",
      header: "Commits",
      align: "right",
      render: (s) => (
        <span className="font-mono text-[12px] text-fg/80">
          {`${shortSha(s.startCommit)} → ${s.endCommit ? shortSha(s.endCommit) : "…"}`}
        </span>
      ),
    },
  ];
}

/**
 * A repo's sessions, newest first: SESSION (worktree folder, linking to the session), BRANCH,
 * STATUS (+ "Forced" when closed with force), STARTED, ENDED (or last seen while open) and
 * COMMITS (start → end, 7-char SHAs). `now` (ms) dates the relative times.
 */
export function SessionTable({ rows, now = Date.now() }: { rows: Session[]; now?: number }) {
  return (
    <Card className="p-2.5">
      <DataTable columns={columns(now)} rows={rows} rowKey={(s) => s.id} empty="No sessions yet" />
    </Card>
  );
}
