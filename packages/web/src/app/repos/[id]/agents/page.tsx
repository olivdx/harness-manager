import { Bot, ChevronRight } from "lucide-react";
import { agents, stringList, type Agent } from "@/lib/api";
import { isApiProblem, load } from "@/lib/load";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { MonoLabel } from "@/components/ui/MonoLabel";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";

function AgentCard({ a }: { a: Agent }) {
  const tools = stringList(a.tools);
  return (
    <Card className="flex flex-col">
      <div className="flex items-center gap-3 border-b border-border px-5 py-3.5">
        <span className="shrink-0 font-mono text-[12px] text-accent">{a.key}</span>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-medium text-fg" title={a.role}>
          {a.role}
        </h2>
        {a.model ? <span className="shrink-0 font-mono text-[12px] text-muted">{a.model}</span> : null}
      </div>
      <div className="flex flex-col gap-4 px-5 py-4">
        <div className="flex flex-col gap-2">
          <MonoLabel>Tools</MonoLabel>
          {tools.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5">
              {tools.map((t) => (
                <li key={t} className="rounded-full border border-border bg-bg/60 px-2 py-0.5 font-mono text-[11.5px] text-fg/85">
                  {t}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-muted">None listed</p>
          )}
        </div>
        <details className="group flex flex-col gap-2">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted transition-colors hover:text-fg [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="size-3.5 transition-transform group-open:rotate-90" strokeWidth={1.75} />
            <MonoLabel className="group-open:text-fg">Instructions</MonoLabel>
          </summary>
          <pre className="mt-2 max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-bg/40 p-3 font-mono text-[12px] leading-5 text-fg/85">
            {a.instructions}
          </pre>
        </details>
      </div>
    </Card>
  );
}

/** The repo's agent definitions: key, role, model, tools and (folded) instructions. */
export default async function AgentsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await load(agents(id));
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Agents" description="Agent roles defined for this repository." />
      {loaded.length > 0 ? (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {loaded.map((a) => (
            <AgentCard key={a.id} a={a} />
          ))}
        </div>
      ) : (
        <Card>
          <EmptyState icon={<Bot />} title="No agents defined" />
        </Card>
      )}
    </div>
  );
}
