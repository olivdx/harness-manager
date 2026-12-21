import type { ReactNode } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { MonoLabel } from "@/components/ui/MonoLabel";

interface HandoffIssue {
  check: string;
  error: string;
  why: string;
  fix: string;
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** The issues of a session's `handoffReport` ({ issues, runIds }), or null when there is no report. */
function issuesOf(report: unknown): HandoffIssue[] | null {
  if (typeof report !== "object" || report === null) return null;
  const issues = (report as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return null;
  return issues
    .filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null)
    .map((i) => ({ check: text(i.check), error: text(i.error), why: text(i.why), fix: text(i.fix) }));
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[3rem_1fr] items-baseline gap-3">
      <MonoLabel>{label}</MonoLabel>
      <p className="min-w-0 break-words">{children}</p>
    </div>
  );
}

/**
 * The session's handoff report: one row per issue (check, error, why, fix), "No issues" when the
 * handoff was clean, and the reason given when the session was closed with force.
 */
export function HandoffIssues({ report, forceReason }: { report: unknown; forceReason?: string | null }) {
  const issues = issuesOf(report);
  return (
    <Card className="flex flex-col">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <h2 className="mr-auto text-[15px] font-medium text-fg">Handoff report</h2>
        {issues && issues.length > 0 ? (
          <span className="font-mono text-[11px] tabular-nums text-muted">{issues.length}</span>
        ) : null}
      </div>
      {forceReason ? (
        <div className="flex flex-col gap-1 border-b border-border bg-amber/5 px-4 py-3">
          <MonoLabel className="text-amber">Closed with force</MonoLabel>
          <p className="break-words text-[13px] text-fg">{forceReason}</p>
        </div>
      ) : null}
      {issues === null ? (
        <p className="px-4 py-5 text-[13px] text-muted">No handoff yet</p>
      ) : issues.length === 0 ? (
        <p className="flex items-center gap-2 px-4 py-5 text-[13px] text-fg">
          <CircleCheck aria-hidden className="size-4 text-green" strokeWidth={1.75} />
          No issues
        </p>
      ) : (
        <ul className="flex flex-col">
          {issues.map((issue, i) => (
            <li
              key={`${i}-${issue.check}`}
              className="flex flex-col gap-2 border-b border-border px-4 py-3.5 text-[13px] last:border-b-0"
            >
              <div className="flex min-w-0 items-start gap-2">
                <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-amber" strokeWidth={1.75} />
                <span className="shrink-0 font-mono text-[12px] text-amber">{issue.check}</span>
                <p className="min-w-0 break-words text-fg">{issue.error}</p>
              </div>
              <div className="flex flex-col gap-1.5 pl-6">
                <Line label="Why">
                  <span className="text-muted">{issue.why}</span>
                </Line>
                <Line label="Fix">
                  <span className="text-fg/90">{issue.fix}</span>
                </Line>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
