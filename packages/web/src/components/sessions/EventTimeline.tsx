import Link from "next/link";
import { ArrowRightLeft, CircleCheck, CircleX, Terminal, Wrench, type LucideIcon } from "lucide-react";
import type { EventKind, SessionEvent } from "@/lib/api";
import { duration, relativeTime } from "@/lib/format";

const KIND: Record<EventKind, { icon: LucideIcon; label: string }> = {
  tool_call: { icon: Wrench, label: "Tool call" },
  state_change: { icon: ArrowRightLeft, label: "State change" },
  run: { icon: Terminal, label: "Run" },
};

/** The run a "run" event recorded (core writes `output.runId`), if any. */
function runIdOf(e: SessionEvent): string | null {
  if (e.kind !== "run" || typeof e.output !== "object" || e.output === null) return null;
  const id = (e.output as { runId?: unknown }).runId;
  return typeof id === "string" ? id : null;
}

/**
 * A session's events in the order given (core sends them oldest first): kind icon, name (mono;
 * a run event links to its run), ok/failed mark, duration and relative time.
 * `now` (ms) dates the relative times.
 */
export function EventTimeline({ events, now = Date.now() }: { events: SessionEvent[]; now?: number }) {
  if (events.length === 0) return <p className="px-4 py-5 text-[13px] text-muted">No events yet</p>;
  return (
    <ol className="flex flex-col">
      {events.map((e) => {
        const { icon: Icon, label } = KIND[e.kind] ?? KIND.tool_call;
        const runId = runIdOf(e);
        return (
          <li key={e.id} className="flex items-center gap-3 border-t border-border px-4 py-2.5 first:border-t-0">
            <span
              title={label}
              className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-fg/80 [&_svg]:size-3.5"
            >
              <Icon aria-hidden strokeWidth={1.75} />
            </span>
            {runId ? (
              <Link
                href={`/runs/${encodeURIComponent(runId)}`}
                title={e.name}
                className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg transition-colors hover:text-accent"
              >
                {e.name}
              </Link>
            ) : (
              <span title={e.name} className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg">
                {e.name}
              </span>
            )}
            {e.ok ? (
              <CircleCheck role="img" aria-label="ok" className="size-4 shrink-0 text-green" strokeWidth={1.75} />
            ) : (
              <CircleX role="img" aria-label="failed" className="size-4 shrink-0 text-red" strokeWidth={1.75} />
            )}
            <span className="w-16 shrink-0 text-right font-mono text-[12px] tabular-nums text-muted">
              {e.durationMs === null ? "" : duration(e.durationMs)}
            </span>
            <span className="w-16 shrink-0 text-right text-[12px] text-muted" title={e.at}>
              {relativeTime(e.at, now)}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
