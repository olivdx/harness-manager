import Link from "next/link";
import { Workflow } from "lucide-react";
import type { RepoStatus } from "@/lib/api";
import { StatusPill } from "@/components/ui/StatusPill";
import { RepoSwitcher } from "./RepoSwitcher";
import { SidebarNav } from "./SidebarNav";

export interface ShellRepo {
  id: string;
  name: string;
  status: RepoStatus;
}

/** Left column: title and repo picker, the menu, and a card for the active repo. */
export function Sidebar({ repos, activeRepoId }: { repos: ShellRepo[]; activeRepoId?: string }) {
  const active = activeRepoId ? repos.find((r) => r.id === activeRepoId) : undefined;
  return (
    <aside className="flex w-60 shrink-0 flex-col bg-bg">
      <div className="flex flex-col gap-3 px-3 pb-5 pt-4">
        <Link href="/" className="flex h-8 items-center gap-2.5 px-2.5 text-[15px] font-semibold tracking-tight text-fg">
          <Workflow aria-hidden className="size-[18px]" strokeWidth={1.75} />
          Harness
        </Link>
        <RepoSwitcher repos={repos.map(({ id, name }) => ({ id, name }))} activeRepoId={activeRepoId} />
      </div>
      <SidebarNav activeRepoId={activeRepoId} />
      <div className="p-3 pt-1">
        <div className="flex items-center gap-3 rounded-card border border-border bg-panel-2/60 p-2.5">
          <span
            aria-hidden
            className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent/15 font-mono text-sm font-medium uppercase text-accent"
          >
            {(active?.name ?? "H").slice(0, 1)}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-[13px] font-medium text-fg" title={active?.name}>
              {active ? active.name : "All repositories"}
            </span>
            {active ? (
              <StatusPill kind="repo" value={active.status} className="self-start" />
            ) : (
              <span className="text-[12px] text-muted">
                {repos.length} {repos.length === 1 ? "repository" : "repositories"}
              </span>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
