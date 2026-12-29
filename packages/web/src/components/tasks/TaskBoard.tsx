"use client";

import { useState } from "react";
import Link from "next/link";
import { GitBranch } from "lucide-react";
import type { FeatureRow, FeatureState } from "@/lib/api";
import { duration, progressText, relativeTime } from "@/lib/format";
import { pillFor } from "@/lib/pill";
import { StatusPill } from "@/components/ui/StatusPill";
import { TaskDetailModal } from "./TaskDetailModal";

/** Board columns, left to right. */
const STATES: FeatureState[] = ["not_started", "active", "blocked", "passing", "merged"];

function lastRunText(run: NonNullable<FeatureRow["lastRun"]>, now: number): string {
  const status = pillFor("run", run.status).label;
  if (run.status === "queued" || run.status === "running") return status;
  const parts = [status, duration(run.durationMs)];
  if (run.finishedAt) parts.push(relativeTime(run.finishedAt, now));
  return parts.join(" · ");
}

function TaskCard({ row, now, onOpen }: { row: FeatureRow; now: number; onOpen: (row: FeatureRow) => void }) {
  const branch = row.claimBranch ?? row.passedRun?.branch ?? null;
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border bg-panel-2/30 p-2.5">
      <button
        type="button"
        onClick={() => onOpen(row)}
        className="flex flex-col gap-2 text-left"
      >
        <div className="flex items-center gap-2">
          <span className="mr-auto text-[13px] font-medium text-fg">{row.key}</span>
          {row.stale ? <span className="text-[11px] font-medium text-amber">Stale</span> : null}
          {row.regressed ? <span className="text-[11px] font-medium text-red">Regressed</span> : null}
          {row.verificationEdited ? (
            <span className="text-[11px] font-medium text-amber" title={row.verification}>
              Edited
            </span>
          ) : null}
        </div>
        <p className="line-clamp-3 text-[12.5px] leading-5 text-fg/80" title={row.behavior}>
          {row.behavior}
        </p>
        {row.state === "blocked" && row.blockedReason ? (
          <p className="line-clamp-2 text-[12px] text-amber" title={row.blockedReason}>
            {row.blockedReason}
          </p>
        ) : null}
        {row.progress ? <p className="text-[12px] text-fg/80">{progressText(row.progress, now)}</p> : null}
        {branch ? (
          <p className="flex min-w-0 items-center gap-1.5 text-muted">
            <GitBranch aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
            <span className="truncate font-mono text-[11.5px]" title={branch}>
              {branch}
            </span>
          </p>
        ) : null}
      </button>
      {row.lastRun ? (
        <Link
          href={`/runs/${encodeURIComponent(row.lastRun.id)}`}
          className="self-start text-[12px] text-muted transition-colors hover:text-accent"
        >
          {lastRunText(row.lastRun, now)}
        </Link>
      ) : null}
    </li>
  );
}

/**
 * The repo's tasks as a board, one column per state: Not started · Active · Blocked ·
 * Ready to merge · Merged. `q` keeps tasks whose key or behavior contains it (any case).
 * `now` (ms) dates the relative times; `showMachine` names the machine in a task's details.
 */
export function TaskBoard({
  rows,
  q = "",
  now = Date.now(),
  showMachine = false,
}: {
  rows: FeatureRow[];
  q?: string;
  now?: number;
  showMachine?: boolean;
}) {
  const term = q.trim().toLowerCase();
  const [selected, setSelected] = useState<FeatureRow | null>(null);
  const visible = term
    ? rows.filter((r) => r.key.toLowerCase().includes(term) || r.behavior.toLowerCase().includes(term))
    : rows;

  return (
    <>
      <div className="grid auto-cols-[minmax(9rem,1fr)] grid-flow-col gap-2.5 overflow-x-auto pb-1">
        {STATES.map((state) => {
          const label = pillFor("feature", state).label;
          const tasks = visible.filter((r) => r.state === state);
          return (
            <section
              key={state}
              aria-label={label}
              className="flex min-w-0 flex-col rounded-card border border-border bg-panel"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-2.5">
                <h2 className="flex min-w-0">
                  <StatusPill kind="feature" value={state} />
                </h2>
                <span className="font-mono text-[11px] tabular-nums text-muted">{tasks.length}</span>
              </div>
              {tasks.length > 0 ? (
                <ul className="flex flex-col gap-2 p-2">
                  {tasks.map((r) => (
                    <TaskCard key={r.id} row={r} now={now} onOpen={setSelected} />
                  ))}
                </ul>
              ) : (
                <p className="px-3 py-6 text-center text-[12.5px] text-muted">{term ? "No matches" : "No tasks"}</p>
              )}
            </section>
          );
        })}
      </div>
      {selected ? <TaskDetailModal row={selected} now={now} showMachine={showMachine} onClose={() => setSelected(null)} /> : null}
    </>
  );
}
