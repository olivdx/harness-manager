import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { repo, type CheckCommand } from "@/lib/api";
import { shortSha } from "@/lib/format";
import { isApiProblem, load } from "@/lib/load";
import { severalMachines } from "@/lib/machines";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { Card } from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { Facts } from "@/components/ui/Facts";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";

const none = <span className="text-muted">—</span>;
const mono = (text: string | null) =>
  text ? (
    <span className="block truncate font-mono text-[12px]" title={text}>
      {text}
    </span>
  ) : (
    none
  );

const CHECK_COLUMNS: Array<Column<CheckCommand>> = [
  { key: "name", header: "Name", render: (c) => <span className="font-medium text-fg">{c.name}</span> },
  {
    key: "command",
    header: "Command",
    truncate: true,
    render: (c) => <span className="font-mono text-[12px] text-fg/85">{c.command}</span>,
  },
  { key: "timeout", header: "Timeout", align: "right", render: (c) => `${c.timeoutSec}s` },
  {
    key: "exclusive",
    header: "Exclusive",
    align: "right",
    render: (c) => (c.exclusive ? "Yes" : <span className="text-muted">No</span>),
  },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="flex flex-col">
      <h2 className="border-b border-border px-5 py-3.5 text-[15px] font-medium text-fg">{title}</h2>
      {children}
    </Card>
  );
}

/** The repo's configuration: where it lives, how to set it up and check it, and its hard constraints. */
export default async function ConfigPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await load(Promise.all([repo(id), severalMachines()]));
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;
  const [r, showMachine] = loaded;
  if (!r) notFound();

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Config" description={`How the harness sets up and checks ${r.name}.`} />
      <Section title="Repository">
        <Facts
          className="p-5"
          items={[
            {
              label: "Local path",
              value:
                r.checkouts.length > 0 ? (
                  <ul className="flex flex-col gap-1">
                    {r.checkouts.map((c) => (
                      <li key={c.machineName} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                        {showMachine ? <span className="text-muted">{c.machineName}</span> : null}
                        {mono(c.localPath)}
                      </li>
                    ))}
                  </ul>
                ) : (
                  none
                ),
              wide: true,
            },
            { label: "Main branch", value: mono(r.mainBranch) },
            { label: "Shell", value: mono(r.shell) },
            { label: "Remote", value: mono(r.remoteUrl), wide: true },
            {
              label: "Root commit",
              value: (
                <span className="font-mono text-[12px]" title={r.rootCommit}>
                  {shortSha(r.rootCommit)}
                </span>
              ),
            },
          ]}
        />
      </Section>
      <Section title="Setup command">
        <div className="p-5">
          {r.setupCommand ? (
            <code className="block whitespace-pre-wrap break-all font-mono text-[12.5px] text-fg/90">{r.setupCommand}</code>
          ) : (
            <p className="text-[13px] text-muted">No setup command</p>
          )}
        </div>
      </Section>
      <Section title="Check commands">
        <div className="p-2.5">
          {/* Check commands have no id and core does not keep names unique: keyed by position. */}
          <DataTable columns={CHECK_COLUMNS} rows={r.checkCommands} empty="No check commands" />
        </div>
      </Section>
      <Section title="Hard constraints">
        {r.hardConstraints.length > 0 ? (
          <ul className="flex flex-col">
            {r.hardConstraints.map((c, i) => (
              <li
                key={`${i}-${c}`}
                className="flex gap-3 border-b border-border px-5 py-3 text-[13px] leading-5 text-fg/90 last:border-b-0"
              >
                <span className="w-5 shrink-0 font-mono text-[12px] text-muted">{i + 1}</span>
                <span className="min-w-0 whitespace-pre-wrap break-words">{c}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-5 py-4 text-[13px] text-muted">No hard constraints</p>
        )}
      </Section>
    </div>
  );
}
