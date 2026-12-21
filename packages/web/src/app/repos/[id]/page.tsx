import { notFound } from "next/navigation";
import { Bot, ListChecks, Settings } from "lucide-react";
import { ApiError, ApiUnreachableError, features, live, repo, runStats } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { ApiUnreachable } from "@/components/ui/ApiUnreachable";
import { StatCard } from "@/components/ui/StatCard";
import { StatusPill } from "@/components/ui/StatusPill";
import { RunsChart } from "@/components/charts/RunsChart";
import { TasksTable } from "@/components/tasks/TasksTable";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function load(id: string, days: 14 | 30) {
  try {
    return await Promise.all([repo(id), features(id), runStats(id, days), live(id)]);
  } catch (e) {
    if (e instanceof ApiUnreachableError) return e;
    if (e instanceof ApiError && e.status === 404) notFound();
    throw e;
  }
}

/** A repo's overview: title and status, two stat cards, the verification-runs chart and the tasks table. */
export default async function RepoPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const q = first(sp.q) ?? "";
  const filter = first(sp.filter) === "merge" ? "merge" : "all";
  const days = first(sp.days) === "30" ? 30 : 14;

  const loaded = await load(id, days);
  if (loaded instanceof ApiUnreachableError) return <ApiUnreachable url={loaded.url} />;
  const [detail, rows, stats, liveData] = loaded;
  if (!detail) notFound();

  const { queue } = detail;
  const tasksDone = queue.passing + queue.merged;
  const tasksTotal = Object.values(queue).reduce((sum, n) => sum + n, 0);
  const agentsLive = liveData.agents.filter((a) => a.status !== "orphaned").length;
  const checks = liveData.runs.length;

  return (
    <div className="flex flex-col gap-5">
      <header className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="truncate text-xl font-semibold tracking-tight text-fg">{detail.name}</h1>
            <StatusPill kind="repo" value={detail.status} />
          </div>
          {detail.description ? <p className="text-sm text-muted">{detail.description}</p> : null}
        </div>
        <Button variant="ghost" href={`/repos/${encodeURIComponent(id)}/config`}>
          <Settings aria-hidden />
          Config
        </Button>
      </header>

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
      <TasksTable rows={rows} q={q} filter={filter} now={Date.now()} />
    </div>
  );
}
