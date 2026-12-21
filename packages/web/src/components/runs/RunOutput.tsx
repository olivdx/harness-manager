import type { RunDetail } from "@/lib/api";
import { stripAnsi } from "@/lib/ansi";
import { duration, shortSha } from "@/lib/format";
import { Card } from "@/components/ui/Card";
import { Facts } from "@/components/ui/Facts";
import { MonoLabel } from "@/components/ui/MonoLabel";
import { StatusPill } from "@/components/ui/StatusPill";

/** One output stream's tail in a mono block, ANSI codes stripped. */
function Stream({ label, text }: { label: string; text: string }) {
  const clean = stripAnsi(text);
  return (
    <Card className="flex flex-col">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <MonoLabel>{label}</MonoLabel>
        <span className="text-[12px] text-muted">last lines</span>
      </div>
      {clean.trim() ? (
        <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words px-4 py-3 font-mono text-[12px] leading-5 text-fg/90">
          {clean}
        </pre>
      ) : (
        <p className="px-4 py-4 text-[13px] text-muted">No output</p>
      )}
    </Card>
  );
}

/**
 * A run: its command (mono) and status pill, then exit code, duration, branch, commit (7-char
 * SHA) and whether the tree was dirty; then the stdout and stderr tails, ANSI codes stripped.
 */
export function RunOutput({ run }: { run: RunDetail }) {
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-5 p-5">
        <div className="flex items-start justify-between gap-4">
          <code className="min-w-0 break-all font-mono text-[13px] leading-5 text-fg">{run.command}</code>
          <StatusPill kind="run" value={run.status} />
        </div>
        <Facts
          items={[
            { label: "Exit code", value: <span className="font-mono">{run.exitCode ?? "—"}</span> },
            { label: "Duration", value: duration(run.durationMs) },
            {
              label: "Branch",
              value: (
                <span className="block truncate font-mono text-[12px]" title={run.branch}>
                  {run.branch}
                </span>
              ),
            },
            {
              label: "Commit",
              value: (
                <span className="font-mono text-[12px]" title={run.commitSha}>
                  {shortSha(run.commitSha)}
                </span>
              ),
            },
            {
              label: "Working tree",
              value: run.dirty ? <span className="text-amber">Dirty</span> : <span className="text-fg/80">Clean</span>,
            },
          ]}
        />
      </Card>
      <Stream label="stdout" text={run.stdoutTail} />
      <Stream label="stderr" text={run.stderrTail} />
    </div>
  );
}
