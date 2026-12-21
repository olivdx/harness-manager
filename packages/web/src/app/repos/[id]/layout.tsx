import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { ApiError, ApiUnreachableError, listRepos, live, type LiveData, type RepoSummary } from "@/lib/api";
import { AppShell } from "@/components/shell/AppShell";
import { AutoRefresh } from "@/components/shell/AutoRefresh";
import { RightPanel } from "@/components/shell/RightPanel";
import { LivePanel } from "@/components/live/LivePanel";

export const dynamic = "force-dynamic";

/**
 * Shell for every /repos/<id> page: sidebar with this repo active, breadcrumb, the repo's Live
 * panel, and a 3-second refresh. With the API down it still renders the shell (no repos, an
 * empty Live panel) and leaves the message to the page.
 */
export default async function RepoLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  let repos: RepoSummary[] = [];
  let liveData: LiveData | null = null;
  try {
    [repos, liveData] = await Promise.all([listRepos(), live(id)]);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) notFound();
    if (!(e instanceof ApiUnreachableError)) throw e;
  }
  const name = repos.find((r) => r.id === id)?.name ?? id;

  return (
    <>
      <AppShell
        repos={repos}
        activeRepoId={id}
        breadcrumb={[{ label: "Repos", href: "/" }, { label: name }]}
        right={liveData ? <LivePanel data={liveData} /> : <RightPanel header="Live">{null}</RightPanel>}
      >
        {children}
      </AppShell>
      <AutoRefresh />
    </>
  );
}
