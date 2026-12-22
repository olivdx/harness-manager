import { docs } from "@/lib/api";
import { isApiProblem, load } from "@/lib/load";
import { DocsTable } from "@/components/docs/DocsTable";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";

/** The repo's docs (specs, plans, topics, notes): title, kind, trigger and timestamps. */
export default async function DocsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await load(docs(id));
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Docs" description="Specs, plans, topics and notes the harness keeps for this repository." />
      <DocsTable repoId={id} rows={loaded} />
    </div>
  );
}
