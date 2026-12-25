import Link from "next/link";
import { notFound } from "next/navigation";
import { listRepos, run, type RunKind } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { isApiProblem, load } from "@/lib/load";
import { severalMachines } from "@/lib/machines";
import { ApiNotice } from "@/components/ui/ApiNotice";
import { PageHeader } from "@/components/ui/PageHeader";
import { RunOutput } from "@/components/runs/RunOutput";

export const dynamic = "force-dynamic";

const KIND: Record<RunKind, string> = { feature: "Verification run", check: "Check run", setup: "Setup run" };

/** One run: what it verified and where, then its command, status and output. */
export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await load(Promise.all([run(id), listRepos(), severalMachines()]), { notFoundOn404: false });
  if (isApiProblem(loaded)) return <ApiNotice error={loaded} />;
  const [r, repos, showMachine] = loaded;
  if (!r) notFound();

  const repoName = repos.find((x) => x.id === r.repoId)?.name ?? r.repoId;
  const link = "text-fg/80 transition-colors hover:text-accent";

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={r.featureKey ? `${KIND[r.kind] ?? r.kind} · ${r.featureKey}` : (KIND[r.kind] ?? r.kind)}
        description={
          <span className="flex flex-wrap items-center gap-x-2">
            <Link href={`/repos/${encodeURIComponent(r.repoId)}`} className={link}>
              {repoName}
            </Link>
            <span aria-hidden>·</span>
            <span title={r.queuedAt}>queued {relativeTime(r.queuedAt)}</span>
            {r.sessionId ? (
              <>
                <span aria-hidden>·</span>
                <Link href={`/sessions/${encodeURIComponent(r.sessionId)}`} className={link}>
                  Session
                </Link>
              </>
            ) : null}
          </span>
        }
      />
      <RunOutput run={r} showMachine={showMachine} />
    </div>
  );
}
