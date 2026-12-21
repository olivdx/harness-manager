import { sessions } from "@/lib/api";
import { isApiProblem, load } from "@/lib/load";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { PageHeader } from "@/components/ui/PageHeader";
import { SessionTable } from "@/components/sessions/SessionTable";

export const dynamic = "force-dynamic";

/** The repo's agent sessions, newest first. */
export default async function SessionsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await load(sessions(id));
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Sessions" description="Every agent session in this repository, newest first." />
      <SessionTable rows={loaded} now={Date.now()} />
    </div>
  );
}
