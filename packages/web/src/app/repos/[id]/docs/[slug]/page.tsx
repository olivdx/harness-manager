import { notFound } from "next/navigation";
import { doc, stringList } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { isApiProblem, load } from "@/lib/load";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { Card } from "@/components/ui/Card";
import { Facts } from "@/components/ui/Facts";
import { MonoLabel } from "@/components/ui/MonoLabel";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";

/** One doc: kind, trigger, linked tasks, then its markdown shown as preformatted text. */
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
            { label: "Updated", value: <span title={d.updatedAt}>{relativeTime(d.updatedAt)}</span> },
          ]}
        />
      </Card>
      <Card className="p-5">
        {d.body.trim() ? (
          <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-6 text-fg/90">{d.body}</pre>
        ) : (
          <p className="text-[13px] text-muted">This doc is empty.</p>
        )}
      </Card>
    </div>
  );
}
