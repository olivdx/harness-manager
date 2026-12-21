import type { ReactNode } from "react";
import { Scale } from "lucide-react";
import { decisions, type Decision } from "@/lib/api";
import { isApiProblem, load } from "@/lib/load";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { MonoLabel } from "@/components/ui/MonoLabel";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";

function Part({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <MonoLabel>{label}</MonoLabel>
      <p className="whitespace-pre-wrap break-words text-[13px] leading-5 text-fg/85">{children}</p>
    </div>
  );
}

function DecisionCard({ d }: { d: Decision }) {
  return (
    <Card className="flex flex-col">
      <div className="flex items-center gap-3 border-b border-border px-5 py-3.5">
        <span className="shrink-0 font-mono text-[12px] text-accent">{d.key}</span>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-medium text-fg" title={d.title}>
          {d.title}
        </h2>
        <span className="shrink-0 font-mono text-[12px] text-muted">{d.date}</span>
      </div>
      <div className="flex flex-col gap-4 px-5 py-4">
        <Part label="Why">{d.rationale}</Part>
        {d.rejected ? <Part label="Rejected">{d.rejected}</Part> : null}
        {d.constraints ? <Part label="Constraints">{d.constraints}</Part> : null}
      </div>
    </Card>
  );
}

/** The repo's recorded decisions: key, title and date, then the rationale, rejected options and constraints. */
export default async function DecisionsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await load(decisions(id));
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Decisions" description="Choices made for this repository, and why." />
      {loaded.length > 0 ? (
        loaded.map((d) => <DecisionCard key={d.id} d={d} />)
      ) : (
        <Card>
          <EmptyState icon={<Scale />} title="No decisions yet" />
        </Card>
      )}
    </div>
  );
}
