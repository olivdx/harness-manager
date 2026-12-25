import type { ReactNode } from "react";
import { listRepos, live } from "@/lib/api";
import { isApiProblem, load } from "@/lib/load";
import { severalMachines } from "@/lib/machines";
import { AppShell } from "@/components/shell/AppShell";
import { AutoRefresh } from "@/components/shell/AutoRefresh";
import { RightPanel } from "@/components/shell/RightPanel";
import { LivePanel } from "@/components/live/LivePanel";

export const dynamic = "force-dynamic";

/**
 * Shell for every /repos/<id> page: sidebar with this repo active, breadcrumb (Repos • <repo>,
 * then the page's own crumbs), the repo's Live panel, and a 3-second refresh. An unknown repo
 * (404) is notFound(). On any other API problem it still renders the shell (no repos, an empty
 * Live panel) and leaves the message to the page.
 */
export default async function RepoLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await load(Promise.all([listRepos(), live(id), severalMachines()]));
  const [repos, liveData, showMachine] = isApiProblem(loaded) ? [[], null, false] : loaded;
  const name = repos.find((r) => r.id === id)?.name ?? id;

  return (
    <>
      <AppShell
        repos={repos}
        activeRepoId={id}
        breadcrumb={[
          { label: "Repos", href: "/" },
          { label: name, href: `/repos/${encodeURIComponent(id)}` },
        ]}
        right={liveData ? <LivePanel data={liveData} showMachine={showMachine} /> : <RightPanel header="Live">{null}</RightPanel>}
      >
        {children}
      </AppShell>
      <AutoRefresh />
    </>
  );
}
