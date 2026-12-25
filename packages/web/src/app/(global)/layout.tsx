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
 * Shell for the pages that span every repo (/, /live, /sessions/<id>, /runs/<id>): no active
 * repo, the page's own breadcrumb, the Live panel across all repos and a 3-second refresh. On an
 * API problem it still renders the shell (no repos, an empty Live panel) and leaves the message
 * to the page.
 */
export default async function GlobalLayout({ children }: { children: ReactNode }) {
  const loaded = await load(Promise.all([listRepos(), live(), severalMachines()]), { notFoundOn404: false });
  const [repos, liveData, showMachine] = isApiProblem(loaded) ? [[], null, false] : loaded;

  return (
    <>
      <AppShell
        repos={repos}
        breadcrumb={[]}
        right={liveData ? <LivePanel data={liveData} showMachine={showMachine} /> : <RightPanel header="Live">{null}</RightPanel>}
      >
        {children}
      </AppShell>
      <AutoRefresh />
    </>
  );
}
