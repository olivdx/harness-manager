import { notFound } from "next/navigation";
import { doc, stringList } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { isApiProblem, load } from "@/lib/load";
import { DocBody } from "@/components/docs/DocBody";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { Card } from "@/components/ui/Card";
import { Facts } from "@/components/ui/Facts";
import { MonoLabel } from "@/components/ui/MonoLabel";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";

/** One doc: kind, trigger, linked tasks, then its body rendered as Markdown. */
export default async function DocPage({ params }: { params: Promise<{ id: string; slug: string }> }) {
  const { id, slug } = await params;
  const loaded = await load(doc(id, slug));
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;
  if (!loaded) notFound();
  const d = loaded;
  const keys = stringList(d.featureKeys);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={d.title} badge={<MonoLabel className="tracking-[0.08em]">{d.kind}</MonoLabel>} />
      <Card className="p-5">
        <Facts
          items={[
            { label: "Trigger", value: d.trigger ?? <span className="text-muted">—</span> },
            {
              label: "Tasks",
              value: keys.length ? <span className="font-medium">{keys.join(", ")}</span> : <span className="text-muted">—</span>,
            },
            { label: "Created", value: <span title={d.createdAt}>{relativeTime(d.createdAt)}</span> },
            { label: "Updated", value: <span title={d.updatedAt}>{relativeTime(d.updatedAt)}</span> },
          ]}
        />
      </Card>
      <Card className="p-5">
        <DocBody body={d.body} />
      </Card>
    </div>
  );
}
