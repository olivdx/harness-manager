import { features } from "@/lib/api";
import { isApiProblem, load } from "@/lib/load";
import { severalMachines } from "@/lib/machines";
import { firstParam, type SearchParams } from "@/lib/params";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { PageHeader } from "@/components/ui/PageHeader";
import { TaskBoard } from "@/components/tasks/TaskBoard";

export const dynamic = "force-dynamic";

/** The repo's tasks as a board, one column per state; ?q= filters by key or behavior. */
export default async function TasksPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const q = firstParam(sp.q) ?? "";
  const loaded = await load(Promise.all([features(id), severalMachines()]));
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;
  const [rows, showMachine] = loaded;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Tasks"
        description={q.trim() ? `Tasks matching “${q.trim()}”, by state.` : "Every task, by state."}
      />
      <TaskBoard rows={rows} q={q} now={Date.now()} showMachine={showMachine} />
    </div>
  );
}
