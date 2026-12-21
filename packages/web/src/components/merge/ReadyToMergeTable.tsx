import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import type { FeatureRow } from "@/lib/api";
import { diffText, shortSha } from "@/lib/format";
import { Card } from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { Flag } from "@/components/ui/Flag";

const muted = (text: string) => <span className="text-muted">{text}</span>;

const COLUMNS: Array<Column<FeatureRow>> = [
  {
    key: "key",
    header: "Key",
    render: (r) => (
      <span className="flex items-center gap-1.5">
        <span className="font-medium text-fg">{r.key}</span>
        {r.verificationEdited ? (
          <Flag tone="amber" title={r.verification}>
            Edited
          </Flag>
        ) : null}
      </span>
    ),
  },
  { key: "behavior", header: "Behavior", truncate: true, render: (r) => <span className="text-fg/80">{r.behavior}</span> },
  {
    key: "branch",
    header: "Branch",
    render: (r) => {
      const branch = r.passedRun?.branch;
      if (!branch) return muted("—");
      return (
        <span className="block max-w-48 truncate font-mono text-[12px] text-fg/80" title={branch}>
          {branch}
        </span>
      );
    },
  },
  {
    key: "commit",
    header: "Commit",
    render: (r) =>
      r.passedRun ? (
        <span className="font-mono text-[12px] text-fg/80" title={r.passedRun.commitSha}>
          {shortSha(r.passedRun.commitSha)}
        </span>
      ) : (
        muted("—")
      ),
  },
  {
    key: "diff",
    header: "Diff",
    align: "right",
    render: (r) => (r.passedRun?.diffStat ? diffText(r.passedRun.diffStat) : muted("—")),
  },
  {
    key: "verify",
    header: "Verify",
    align: "right",
    render: (r) =>
      r.passedRun ? (
        <Link
          href={`/runs/${encodeURIComponent(r.passedRun.id)}`}
          className="inline-flex items-center gap-1 text-[13px] text-fg/80 transition-colors hover:text-accent [&_svg]:size-3.5"
        >
          View output
          <ArrowUpRight aria-hidden strokeWidth={1.75} />
        </Link>
      ) : (
        muted("—")
      ),
  },
];

/**
 * Tasks whose verification passed, ready for the user to merge by hand: KEY (plus an amber
 * "Edited" flag, titled with the current command, when an agent changed the verification
 * command: check it before merging), BEHAVIOR,
 * BRANCH and COMMIT of the passed run (mono, 7-char SHA), DIFF (+ins −del) and a link to the
 * passed run's output.
 */
export function ReadyToMergeTable({ rows }: { rows: FeatureRow[] }) {
  return (
    <Card className="p-2.5">
      <DataTable columns={COLUMNS} rows={rows} rowKey={(r) => r.id} empty="No tasks are ready to merge" />
    </Card>
  );
}
