import Link from "next/link";
import type { RepoSummary } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { Card } from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { StatusPill } from "@/components/ui/StatusPill";

const repoHref = (r: RepoSummary, page = "") => `/repos/${encodeURIComponent(r.id)}${page}`;

function columns(now: number): Array<Column<RepoSummary>> {
  return [
    {
      key: "repo",
      header: "Repo",
      truncate: true,
      render: (r) => (
        <span className="flex min-w-0 items-baseline gap-3">
          <Link href={repoHref(r)} className="shrink-0 font-medium text-fg transition-colors hover:text-accent">
            {r.name}
          </Link>
          <span className="min-w-0 truncate text-muted">{r.description ?? r.checkouts[0]?.localPath}</span>
        </span>
      ),
    },
    { key: "status", header: "Status", render: (r) => <StatusPill kind="repo" value={r.status} /> },
    {
      key: "tasks",
      header: "Tasks",
      align: "right",
      render: (r) => (
        <>
          {r.tasksDone}
          <span className="text-muted">/{r.tasksTotal}</span>
        </>
      ),
    },
    { key: "agents", header: "Agents", align: "right", render: (r) => r.agentsLive },
    {
      key: "merge",
      header: "Ready to merge",
      align: "right",
      render: (r) =>
        r.readyToMerge > 0 ? (
          <Link href={repoHref(r, "/merge")} className="text-accent transition-colors hover:text-fg">
            {r.readyToMerge}
          </Link>
        ) : (
          <span className="text-muted">0</span>
        ),
    },
    {
      key: "activity",
      header: "Last activity",
      align: "right",
      render: (r) => (
        <span className="text-fg/80">{r.lastActivityAt ? relativeTime(r.lastActivityAt, now) : "—"}</span>
      ),
    },
  ];
}

/**
 * Every repository: REPO (name, linking to it, and its description or path), STATUS, TASKS
 * done/total, AGENTS live, READY TO MERGE (linking to the merge page) and LAST ACTIVITY.
 * `q` keeps repos whose name contains it (any case). `now` (ms) dates the relative times.
 */
export function RepoTable({ rows, q = "", now = Date.now() }: { rows: RepoSummary[]; q?: string; now?: number }) {
  const term = q.trim().toLowerCase();
  const visible = term ? rows.filter((r) => r.name.toLowerCase().includes(term)) : rows;
  const empty = rows.length === 0 ? "No repositories yet" : `No repositories match “${q.trim()}”`;
  return (
    <Card className="flex flex-col">
      <div className="px-4 py-3">
        <h2 className="text-[15px] font-medium text-fg">Repositories</h2>
      </div>
      <div className="px-2.5 pb-2.5">
        <DataTable columns={columns(now)} rows={visible} rowKey={(r) => r.id} empty={empty} />
      </div>
    </Card>
  );
}
