import type { ReactNode } from "react";
import Link from "next/link";
import { listRepos, live, type LiveAgent, type LiveRun } from "@/lib/api";
import { clientNames, clientWithVersion } from "@/lib/clients";
import { duration, folderName, relativeTime } from "@/lib/format";
import { isApiProblem, load } from "@/lib/load";
import { severalMachines } from "@/lib/machines";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { Card } from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { MachineName } from "@/components/ui/MachineName";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatusPill } from "@/components/ui/StatusPill";

export const dynamic = "force-dynamic";

const muted = (text: string) => <span className="text-muted">{text}</span>;
const mono = (text: string) => (
  <span className="block max-w-48 truncate font-mono text-[12px] text-fg/80" title={text}>
    {text}
  </span>
);
const repoLink = (id: string, name: string) => (
  <Link href={`/repos/${encodeURIComponent(id)}`} className="text-fg/80 transition-colors hover:text-accent">
    {name}
  </Link>
);

function agentColumns(now: number, showMachine: boolean): Array<Column<LiveAgent>> {
  return [
    {
      key: "worktree",
      header: "Worktree",
      render: (a) => {
        const name = folderName(a.worktreePath);
        const look = "inline-block max-w-48 truncate align-bottom font-medium text-fg";
        const worktree = a.sessionId ? (
          <Link href={`/sessions/${encodeURIComponent(a.sessionId)}`} title={a.worktreePath} className={`${look} hover:text-accent`}>
            {name}
          </Link>
        ) : (
          <span title={a.worktreePath} className={look}>
            {name}
          </span>
        );
        return (
          <>
            {worktree}
            <MachineName name={a.machineName} show={showMachine} />
          </>
        );
      },
    },
    {
      key: "client",
      header: "Client",
      render: (a) =>
        a.clients.length > 0 ? (
          <span className="block min-w-24 max-w-28 whitespace-normal break-words text-fg/80" title={a.clients.map(clientWithVersion).join(", ")}>
            {clientNames(a.clients)}
          </span>
        ) : (
          muted("—")
        ),
    },
    { key: "repo", header: "Repo", render: (a) => repoLink(a.repoId, a.repoName) },
    { key: "branch", header: "Branch", render: (a) => (a.branch ? mono(a.branch) : muted("—")) },
    {
      key: "task",
      header: "Task",
      truncate: true,
      render: (a) =>
        a.claim ? (
          <span>
            <span className="font-medium text-fg">{a.claim.key}</span> <span className="text-muted">{a.claim.behavior}</span>
          </span>
        ) : (
          muted("No task claimed")
        ),
    },
    { key: "status", header: "Status", render: (a) => <StatusPill kind="live" value={a.status} /> },
    {
      key: "event",
      header: "Last event",
      align: "right",
      render: (a) =>
        a.lastEvent ? (
          <span className="flex flex-col text-[12px] leading-4 text-muted">
            <span className="font-mono text-fg/80">{a.lastEvent.name}</span>
            {relativeTime(a.lastEvent.at, now)}
          </span>
        ) : a.status === "paused" && a.pauseNote ? (
          <span className="inline-block max-w-64 truncate align-middle text-[12px] text-muted" title={a.pauseNote}>
            {a.pauseNote}
          </span>
        ) : (
          muted("—")
        ),
    },
  ];
}

function runColumns(repoName: (id: string) => string, showMachine: boolean): Array<Column<LiveRun>> {
  return [
    {
      key: "command",
      header: "Command",
      truncate: true,
      render: (r) => (
        <Link href={`/runs/${encodeURIComponent(r.id)}`} className="font-mono text-[12px] text-fg transition-colors hover:text-accent">
          {r.command}
        </Link>
      ),
    },
    { key: "repo", header: "Repo", render: (r) => repoLink(r.repoId, repoName(r.repoId)) },
    { key: "task", header: "Task", render: (r) => r.featureKey ?? muted(r.kind) },
    {
      key: "worktree",
      header: "Worktree",
      render: (r) => (
        <>
          <span className="inline-block max-w-40 truncate align-bottom text-fg/80" title={r.worktreePath}>
            {folderName(r.worktreePath)}
          </span>
          <MachineName name={r.machineName} show={showMachine} />
        </>
      ),
    },
    { key: "status", header: "Status", render: (r) => <StatusPill kind="run" value={r.status} /> },
    {
      key: "elapsed",
      header: "Elapsed",
      align: "right",
      render: (r) => <span className="font-mono text-[12px] text-fg/80">{duration(r.elapsedMs)}</span>,
    },
  ];
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <Card className="flex flex-col">
      <div className="flex items-center gap-2 px-4 py-3">
        <h2 className="mr-auto text-[15px] font-medium text-fg">{title}</h2>
        <span className="font-mono text-[11px] tabular-nums text-muted">{count}</span>
      </div>
      <div className="overflow-x-auto px-2.5 pb-2.5">{children}</div>
    </Card>
  );
}

/**
 * Everything running now, across every repo: agents (open sessions, plus active claims whose
 * session is gone: Paused with its note, or Orphaned) and queued or running checks.
 */
export default async function LivePage() {
  const loaded = await load(Promise.all([live(), listRepos(), severalMachines()]), { notFoundOn404: false });
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;
  const [{ agents, runs }, repos, showMachine] = loaded;
  const names = new Map(repos.map((r) => [r.id, r.name]));
  const now = Date.now();

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Live"
        description="Agents with an open session or an active claimed task, and the checks queued or running, in every repository."
      />
      <Section title="Agents" count={agents.length}>
        <DataTable
          columns={agentColumns(now, showMachine)}
          rows={agents}
          rowKey={(a) => a.sessionId ?? `claim:${a.repoId}:${a.machineName}:${a.worktreePath}`}
          empty="No agents running"
        />
      </Section>
      <Section title="Running" count={runs.length}>
        <DataTable
          columns={runColumns((id) => names.get(id) ?? id, showMachine)}
          rows={runs}
          rowKey={(r) => r.id}
          empty="No checks queued or running"
        />
      </Section>
    </div>
  );
}
