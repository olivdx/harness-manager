"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Circle, CircleCheck, CircleDot, CircleSlash, GitMerge, type LucideIcon } from "lucide-react";
import type { FeatureRow, FeatureState } from "@/lib/api";
import { cn } from "@/lib/cn";
import { diffText, duration, relativeTime } from "@/lib/format";
import { pillFor } from "@/lib/pill";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { StatusPill } from "@/components/ui/StatusPill";

export type TaskFilter = "all" | "merge";

const STATE_ICON: Record<FeatureState, LucideIcon> = {
  not_started: Circle,
  active: CircleDot,
  blocked: CircleSlash,
  passing: CircleCheck,
  merged: GitMerge,
};

const muted = (text: string) => <span className="text-muted">{text}</span>;

/** A small flag beside the state pill, in the same dotted-chip style. */
function Flag({ tone, children }: { tone: "amber" | "red"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-bg/60 px-2 py-0.5 text-[11px] font-medium leading-4",
        tone === "amber" ? "text-amber" : "text-red",
      )}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}

function lastRunText(run: NonNullable<FeatureRow["lastRun"]>, now: number): string {
  if (run.status === "queued" || run.status === "running") return pillFor("run", run.status).label;
  const parts = [duration(run.durationMs)];
  if (run.finishedAt) parts.push(relativeTime(run.finishedAt, now));
  return parts.join(" · ");
}

function columns(now: number): Array<Column<FeatureRow>> {
  return [
    {
      key: "task",
      header: "Task",
      truncate: true,
      render: (r) => {
        const Icon = STATE_ICON[r.state];
        return (
          <span className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden
              className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-fg/80 [&_svg]:size-3.5"
            >
              <Icon strokeWidth={1.75} />
            </span>
            <span className="shrink-0 font-medium text-fg">{r.key}</span>
            <span className="min-w-0 truncate text-muted">{r.behavior}</span>
          </span>
        );
      },
    },
    {
      key: "status",
      header: "",
      render: (r) => (
        <span className="flex items-center gap-1.5">
          <StatusPill kind="feature" value={r.state} />
          {r.stale ? <Flag tone="amber">Stale</Flag> : null}
          {r.regressed ? <Flag tone="red">Regressed</Flag> : null}
        </span>
      ),
    },
    {
      key: "branch",
      header: "Branch",
      render: (r) => {
        const branch = r.claimBranch ?? r.passedRun?.branch ?? null;
        if (!branch) return muted("—");
        return (
          <span className="block max-w-48 truncate font-mono text-[12px] text-fg/80" title={branch}>
            {branch}
          </span>
        );
      },
    },
    {
      key: "last-run",
      header: "Last run",
      render: (r) => {
        if (!r.lastRun) return muted("—");
        return (
          <Link
            href={`/runs/${encodeURIComponent(r.lastRun.id)}`}
            title={`${pillFor("run", r.lastRun.status).label} run`}
            className="text-[13px] text-fg/80 transition-colors hover:text-accent"
          >
            {lastRunText(r.lastRun, now)}
          </Link>
        );
      },
    },
    {
      key: "diff",
      header: "Diff",
      align: "right",
      render: (r) => (r.passedRun?.diffStat ? diffText(r.passedRun.diffStat) : muted("—")),
    },
  ];
}

/**
 * The repo's tasks: TASK, state pill (+ stale / regressed flags), BRANCH, LAST RUN, DIFF.
 * `q` keeps rows whose key or behavior contains it (any case); `filter: "merge"` keeps passing
 * tasks. The header's All / Ready to merge buttons set `?filter=` and keep the other params.
 * `now` (ms) dates the relative times; pass the server's clock so hydration renders the same text.
 */
export function TasksTable({
  rows,
  q = "",
  filter = "all",
  now = Date.now(),
}: {
  rows: FeatureRow[];
  q?: string;
  filter?: TaskFilter;
  now?: number;
}) {
  const pathname = usePathname();
  const params = useSearchParams();

  const term = q.trim().toLowerCase();
  const visible = rows.filter(
    (r) =>
      (filter !== "merge" || r.state === "passing") &&
      (!term || r.key.toLowerCase().includes(term) || r.behavior.toLowerCase().includes(term)),
  );

  function hrefFor(f: TaskFilter): string {
    const next = new URLSearchParams(params.toString());
    if (f === "merge") next.set("filter", "merge");
    else next.delete("filter");
    const qs = next.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  }

  const empty =
    rows.length === 0
      ? "No tasks yet"
      : term
        ? `No tasks match “${q.trim()}”`
        : filter === "merge"
          ? "No tasks are ready to merge"
          : "No tasks yet";

  return (
    <Card className="flex flex-col">
      <div className="flex items-center gap-2 px-4 py-3">
        <h2 className="mr-auto text-[15px] font-medium text-fg">Tasks</h2>
        {(["all", "merge"] as const).map((f) => (
          <Button
            key={f}
            href={hrefFor(f)}
            scroll={false}
            variant={filter === f ? "default" : "ghost"}
            aria-current={filter === f ? "true" : undefined}
          >
            {f === "all" ? "All" : "Ready to merge"}
          </Button>
        ))}
      </div>
      <div className="px-2.5 pb-2.5">
        <DataTable columns={columns(now)} rows={visible} rowKey={(r) => r.id} empty={empty} />
      </div>
    </Card>
  );
}
