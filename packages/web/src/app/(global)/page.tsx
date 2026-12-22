import { Bot, FolderGit2 } from "lucide-react";
import { listRepos, live } from "@/lib/api";
import { countLiveAgents } from "@/lib/live";
import { isApiProblem, load } from "@/lib/load";
import { firstParam, type SearchParams } from "@/lib/params";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatCard } from "@/components/ui/StatCard";
import { RepoTable } from "@/components/repos/RepoTable";

export const dynamic = "force-dynamic";

/** Every repository: two stat cards (repositories, agents live) and the repo table, filtered by ?q=. */
export default async function OverviewPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const q = firstParam((await searchParams).q) ?? "";
  const loaded = await load(Promise.all([listRepos(), live()]), { notFoundOn404: false });
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;
  const [repos, liveData] = loaded;

  const ready = repos.filter((r) => r.status === "ready").length;
  const agentsLive = countLiveAgents(liveData.agents);
  const checks = liveData.runs.length;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Overview" description="Every repository the harness tracks." />
      <div className="grid gap-4 md:grid-cols-2">
        <StatCard
          icon={<FolderGit2 />}
          label="Repositories"
          value={repos.length}
          caption={`${ready} ready`}
          emphasis={String(ready)}
        />
        <StatCard
          icon={<Bot />}
          label="Agents live"
          value={agentsLive}
          caption={`${checks} ${checks === 1 ? "check" : "checks"} running now`}
          emphasis={String(checks)}
        />
      </div>
      <RepoTable rows={repos} q={q} now={Date.now()} />
    </div>
  );
}
