import Link from "next/link";
import { docs, type DocListItem } from "@/lib/api";
import { isApiProblem, load } from "@/lib/load";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { Card } from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { MonoLabel } from "@/components/ui/MonoLabel";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";

function columns(repoId: string): Array<Column<DocListItem>> {
  return [
    {
      key: "title",
      header: "Title",
      render: (d) => (
        <Link
          href={`/repos/${encodeURIComponent(repoId)}/docs/${encodeURIComponent(d.slug)}`}
          title={d.title}
          className="block max-w-80 truncate font-medium text-fg transition-colors hover:text-accent"
        >
          {d.title}
        </Link>
      ),
    },
    { key: "kind", header: "Kind", render: (d) => <MonoLabel className="tracking-[0.08em]">{d.kind}</MonoLabel> },
    {
      key: "trigger",
      header: "Trigger",
      truncate: true,
      render: (d) => (d.trigger ? <span className="text-fg/80">{d.trigger}</span> : <span className="text-muted">—</span>),
    },
  ];
}

/** The repo's docs (specs, plans, topics, notes): title, kind and the trigger that says when to read it. */
export default async function DocsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await load(docs(id));
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Docs" description="Specs, plans, topics and notes the harness keeps for this repository." />
      <Card className="p-2.5">
        <DataTable columns={columns(id)} rows={loaded} rowKey={(d) => d.id} empty="No docs yet" />
      </Card>
    </div>
  );
}
