import type { ReactNode } from "react";
import { Bot, GitBranch, Plug, Terminal } from "lucide-react";
import type { LiveAgent, LiveData, LiveRun } from "@/lib/api";
import { clientNames, clientWithVersion } from "@/lib/clients";
import { duration, folderName, progressText, relativeTime } from "@/lib/format";
import { RightPanel } from "@/components/shell/RightPanel";
import { EmptyState } from "@/components/ui/EmptyState";
import { MachineName } from "@/components/ui/MachineName";
import { MonoLabel } from "@/components/ui/MonoLabel";
import { StatusPill } from "@/components/ui/StatusPill";
import { CopyChip } from "./CopyChip";

/** The harness prompts that start an agent session, offered as copy chips when nothing runs. */
const PROMPT_NAMES = ["harness-dispatch", "harness-worker", "harness-start"];

function Section({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col">
      <div className="flex items-center justify-between px-5 pb-2.5 pt-4">
        <MonoLabel>{label}</MonoLabel>
        <span className="font-mono text-[11px] tabular-nums text-muted">{count}</span>
      </div>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

function AgentRow({ agent, showMachine }: { agent: LiveAgent; showMachine: boolean }) {
  const { claim, clients, lastEvent } = agent;
  return (
    <li className="flex flex-col gap-1.5 border-t border-border px-5 py-3.5">
      <div className="flex items-center justify-between gap-3">
        <span className="truncate text-[13px] font-medium text-fg" title={agent.worktreePath}>
          {folderName(agent.worktreePath)}
          <MachineName name={agent.machineName} show={showMachine} />
        </span>
        <StatusPill kind="live" value={agent.status} />
      </div>
      {clients.length > 0 ? (
        <div className="flex min-w-0 items-center gap-1.5 text-muted">
          <Plug aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="truncate text-[12px]" title={clients.map(clientWithVersion).join(", ")}>
            {clientNames(clients)}
          </span>
        </div>
      ) : null}
      {agent.branch ? (
        <div className="flex min-w-0 items-center gap-1.5 text-muted">
          <GitBranch aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="truncate font-mono text-[12px]" title={agent.branch}>
            {agent.branch}
          </span>
        </div>
      ) : null}
      {claim ? (
        <p className="truncate text-[12.5px] text-fg/80" title={`${claim.key} ${claim.behavior}`}>
          <span className="font-medium text-fg">{claim.key}</span> {claim.behavior}
        </p>
      ) : (
        <p className="text-[12.5px] text-muted">No task claimed</p>
      )}
      {agent.progress ? <p className="text-[12px] text-fg/80">{progressText(agent.progress)}</p> : null}
      <p className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted">
        {lastEvent ? (
          <>
            <span className="truncate font-mono" title={lastEvent.name}>
              {lastEvent.name}
            </span>
            <span aria-hidden>·</span>
            <span className="shrink-0">{relativeTime(lastEvent.at)}</span>
          </>
        ) : agent.status === "paused" && agent.pauseNote ? (
          <span className="truncate" title={agent.pauseNote}>
            {agent.pauseNote}
          </span>
        ) : agent.status === "orphaned" ? (
          "Claimed, but no session is open"
        ) : (
          "No events yet"
        )}
      </p>
    </li>
  );
}

function RunRow({ run, showMachine }: { run: LiveRun; showMachine: boolean }) {
  return (
    <li className="flex items-center gap-3 border-t border-border px-5 py-3">
      <Terminal aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="truncate font-mono text-[12px] text-fg" title={run.command}>
          {run.command}
        </p>
        <p className="truncate text-[11.5px] text-muted">
          {run.featureKey ?? run.kind} · {folderName(run.worktreePath)}
          <MachineName name={run.machineName} show={showMachine} />
        </p>
      </div>
      <span className="shrink-0 font-mono text-[12px] tabular-nums text-muted">
        {run.status === "queued" ? `Queued · ${duration(run.elapsedMs)}` : duration(run.elapsedMs)}
      </span>
    </li>
  );
}

/**
 * The shell's right column: agents with an open session or an active claim (worktree folder,
 * clients, branch, claimed task, what it has changed, live pill, last event — or the pause note of a paused claim) and the
 * checks queued or running. With no agents it offers the harness prompts as copy chips.
 * `showMachine` adds the machine to each worktree.
 */
export function LivePanel({ data, showMachine = false }: { data: LiveData; showMachine?: boolean }) {
  const { agents, runs } = data;
  return (
    <RightPanel header="Live">
      {agents.length > 0 ? (
        <Section label="Agents" count={agents.length}>
          {agents.map((a) => (
            <AgentRow
              key={a.sessionId ?? `claim:${a.repoId}:${a.machineName}:${a.worktreePath}`}
              agent={a}
              showMachine={showMachine}
            />
          ))}
        </Section>
      ) : (
        <EmptyState icon={<Bot />} title="No agents running">
          <p>Start an agent session with one of these prompts.</p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {PROMPT_NAMES.map((name) => (
              <CopyChip key={name} text={name} />
            ))}
          </div>
        </EmptyState>
      )}
      {runs.length > 0 ? (
        <Section label="Running" count={runs.length}>
          {runs.map((r) => (
            <RunRow key={r.id} run={r} showMachine={showMachine} />
          ))}
        </Section>
      ) : null}
    </RightPanel>
  );
}
