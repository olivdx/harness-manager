"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import type { FeatureRow } from "@/lib/api";
import { diffText, duration, relativeTime, shortSha } from "@/lib/format";
import { cn } from "@/lib/cn";
import { pillFor } from "@/lib/pill";
import { DocBody } from "@/components/docs/DocBody";
import { Flag } from "@/components/ui/Flag";
import { MachineName } from "@/components/ui/MachineName";
import { MonoLabel } from "@/components/ui/MonoLabel";
import { StatusPill } from "@/components/ui/StatusPill";

function lastRunText(run: NonNullable<FeatureRow["lastRun"]>, now: number): string {
  const status = pillFor("run", run.status).label;
  if (run.status === "queued" || run.status === "running") return status;
  const parts = [status, duration(run.durationMs)];
  if (run.finishedAt) parts.push(relativeTime(run.finishedAt, now));
  return parts.join(" · ");
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <MonoLabel>{label}</MonoLabel>
      <div className="text-[13px] leading-5 text-fg">{children}</div>
    </section>
  );
}

/**
 * Details for one task, using the FeatureRow the page already loaded.
 * `showMachine` adds the machine to the claimed worktree. Closes on Escape, the close button, or a backdrop click.
 */
export function TaskDetailModal({
  row,
  now = Date.now(),
  showMachine = false,
  onClose,
}: {
  row: FeatureRow;
  now?: number;
  showMachine?: boolean;
  onClose: () => void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const claimed = Boolean(row.claimBranch || row.claimWorktree);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.focus();

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onCloseRef.current();
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        data-testid="task-modal-backdrop"
        className="absolute inset-0 bg-bg/70"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cn(
          "relative z-10 flex w-full flex-col overflow-hidden rounded-card border border-border bg-panel shadow-lg outline-none",
          // A description is a plan section: give it room to read.
          row.description ? "max-h-[85vh] max-w-[880px]" : "max-h-[min(80vh,720px)] max-w-[640px]",
        )}
      >
        <header className="flex items-start gap-3 border-b border-border px-5 py-4">
          <div className="mr-auto flex min-w-0 flex-col gap-2">
            <h2 id={titleId} className="text-[15px] font-medium text-fg">
              {row.key}
            </h2>
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusPill kind="feature" value={row.state} />
              {row.stale ? <Flag tone="amber">Stale</Flag> : null}
              {row.regressed ? <Flag tone="red">Regressed</Flag> : null}
              {row.verificationEdited ? (
                <Flag tone="amber" title={row.verification}>
                  Edited
                </Flag>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border text-muted transition-colors hover:bg-panel-2 hover:text-fg"
          >
            <X aria-hidden className="size-4" strokeWidth={1.75} />
          </button>
        </header>
        <div className="flex flex-col gap-4 overflow-y-auto px-5 py-4">
          <Section label="Behavior">
            <p className="whitespace-pre-wrap text-fg/90">{row.behavior}</p>
          </Section>
          {row.description ? (
            <Section label="Description">
              <DocBody body={row.description} />
            </Section>
          ) : null}
          <Section label="Verification">
            <code className="block whitespace-pre-wrap break-all font-mono text-[12.5px] text-fg/90">{row.verification}</code>
          </Section>
          <Section label="Depends on">
            {row.dependsOn.length > 0 ? (
              row.dependsOn.join(", ")
            ) : (
              <span className="text-muted">—</span>
            )}
          </Section>
          {row.requiredSkills.length > 0 ? (
            <Section label="Required skills">
              <span className="break-words font-mono text-[12.5px]">{row.requiredSkills.join(", ")}</span>
            </Section>
          ) : null}
          {claimed ? (
            <Section label="Claim">
              <div className="flex flex-col gap-1">
                {row.claimBranch ? <span className="font-mono text-[12.5px]">{row.claimBranch}</span> : null}
                {row.claimWorktree ? (
                  <span className="break-all font-mono text-[12.5px] text-fg/80">
                    {row.claimWorktree}
                    <MachineName name={row.machineName} show={showMachine} />
                  </span>
                ) : null}
              </div>
            </Section>
          ) : null}
          {row.blockedReason ? (
            <Section label="Blocked reason">
              <p className="whitespace-pre-wrap text-amber">{row.blockedReason}</p>
            </Section>
          ) : null}
          {row.pauseNote ? (
            <Section label="Pause note">
              <p className="whitespace-pre-wrap">{row.pauseNote}</p>
            </Section>
          ) : null}
          {row.lastRun ? (
            <Section label="Last run">
              <Link
                href={`/runs/${encodeURIComponent(row.lastRun.id)}`}
                className="text-fg/80 transition-colors hover:text-accent"
              >
                {lastRunText(row.lastRun, now)}
              </Link>
            </Section>
          ) : null}
          {row.passedRun ? (
            <Section label="Passed run">
              <div className="flex flex-col gap-1 font-mono text-[12.5px]">
                <span>{shortSha(row.passedRun.commitSha)}</span>
                <span>{row.passedRun.branch}</span>
                {row.passedRun.diffStat ? (
                  <span>
                    {row.passedRun.diffStat.files} files · {diffText(row.passedRun.diffStat)}
                  </span>
                ) : null}
              </div>
            </Section>
          ) : null}
          {row.mergedAt ? (
            <Section label="Merged at">
              <span title={row.mergedAt}>{relativeTime(row.mergedAt, now)}</span>
            </Section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
