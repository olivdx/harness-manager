import Link from "next/link";
import { notFound } from "next/navigation";
import { listRepos, session } from "@/lib/api";
import { folderName, relativeTime, shortSha } from "@/lib/format";
import { isApiProblem, load } from "@/lib/load";
import { severalMachines } from "@/lib/machines";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { Card } from "@/components/ui/Card";
import { Facts } from "@/components/ui/Facts";
import { MachineName } from "@/components/ui/MachineName";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatusPill } from "@/components/ui/StatusPill";
import { EventTimeline } from "@/components/sessions/EventTimeline";
import { HandoffIssues } from "@/components/sessions/HandoffIssues";

export const dynamic = "force-dynamic";

/** One session: where it ran, its handoff report (and force reason), then its events in order. */
export default async function SessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await load(Promise.all([session(id), listRepos(), severalMachines()]), { notFoundOn404: false });
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;
  const [s, repos, showMachine] = loaded;
  if (!s) notFound();

  const now = Date.now();
  const repoName = repos.find((r) => r.id === s.repoId)?.name ?? s.repoId;
  const mono = (text: string, title = text) => (
    <span className="block truncate font-mono text-[12px]" title={title}>
      {text}
    </span>
  );

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={folderName(s.worktreePath)}
        badge={<StatusPill kind="session" value={s.status} />}
        description={s.summary ?? "No summary yet."}
      />
      <Card className="p-5">
        <Facts
          items={[
            {
              label: "Repo",
              value: (
                <Link
                  href={`/repos/${encodeURIComponent(s.repoId)}/sessions`}
                  className="block truncate transition-colors hover:text-accent"
                >
                  {repoName}
                </Link>
              ),
            },
            { label: "Branch", value: mono(s.branch) },
            {
              label: "Worktree",
              value: (
                <span className="block break-all font-mono text-[12px]">
                  {s.worktreePath}
                  <MachineName name={s.machineName} show={showMachine} />
                </span>
              ),
              wide: true,
            },
            {
              label: "Commits",
              value: mono(
                `${shortSha(s.startCommit)} → ${s.endCommit ? shortSha(s.endCommit) : "…"}`,
                `${s.startCommit} → ${s.endCommit ?? "(still open)"}`,
              ),
            },
            { label: "Started", value: <span title={s.startedAt}>{relativeTime(s.startedAt, now)}</span> },
            {
              label: s.endedAt ? "Ended" : "Last seen",
              value: (
                <span title={s.endedAt ?? s.lastSeenAt}>{relativeTime(s.endedAt ?? s.lastSeenAt, now)}</span>
              ),
            },
          ]}
        />
      </Card>
      <HandoffIssues report={s.handoffReport} forceReason={s.forceReason} />
      <Card className="flex flex-col">
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <h2 className="mr-auto text-[15px] font-medium text-fg">Events</h2>
          <span className="font-mono text-[11px] tabular-nums text-muted">{s.events.length}</span>
        </div>
        <EventTimeline events={s.events} now={now} />
      </Card>
    </div>
  );
}
