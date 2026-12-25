import { notFound } from "next/navigation";
import { Bot, ListChecks, Settings } from "lucide-react";
import { features, live, repo, runStats } from "@/lib/api";
import { countLiveAgents } from "@/lib/live";
import { isApiProblem, load } from "@/lib/load";
import { severalMachines } from "@/lib/machines";
import { firstParam, type SearchParams } from "@/lib/params";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatCard } from "@/components/ui/StatCard";
import { StatusPill } from "@/components/ui/StatusPill";
import { RunsChart } from "@/components/charts/RunsChart";
import { TasksTable } from "@/components/tasks/TasksTable";

export const dynamic = "force-dynamic";

/** A repo's overview: title and status, two stat cards, the verification-runs chart and the tasks table. */
export default async function RepoPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const q = firstParam(sp.q) ?? "";
  const filter = firstParam(sp.filter) === "merge" ? "merge" : "all";
  const days = firstParam(sp.days) === "30" ? 30 : 14;

  const loaded = await load(Promise.all([repo(id), features(id), runStats(id, days), live(id), severalMachines()]));
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;
  const [detail, rows, stats, liveData, showMachine] = loaded;
  if (!detail) notFound();

  const { queue } = detail;
  const tasksDone = queue.passing + queue.merged;
  const tasksTotal = Object.values(queue).reduce((sum, n) => sum + n, 0);
  const agentsLive = countLiveAgents(liveData.agents);
  const checks = liveData.runs.length;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={detail.name}
        badge={<StatusPill kind="repo" value={detail.status} />}
        description={detail.description}
      >
        <Button variant="ghost" href={`/repos/${encodeURIComponent(id)}/config`}>
          <Settings aria-hidden />
          Config
        </Button>
      </PageHeader>

      <div className="grid gap-4 md:grid-cols-2">
        <StatCard
          icon={<ListChecks />}
          label="Tasks done"
          value={
            <>
              {tasksDone}
              <span className="text-muted">/{tasksTotal}</span>
            </>
          }
          caption="passing or merged"
        />
        <StatCard
          icon={<Bot />}
          label="Agents live"
          value={agentsLive}
          caption={`${checks} ${checks === 1 ? "check" : "checks"} running now`}
          emphasis={String(checks)}
        />
      </div>

      <RunsChart data={stats} days={days} />
      <TasksTable rows={rows} q={q} filter={filter} now={Date.now()} showMachine={showMachine} />
    </div>
  );
}
