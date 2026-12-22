"use client";

import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import type { SkillEntry, SkillSource } from "@/lib/api";
import { byteSize, shortSha } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Flag } from "@/components/ui/Flag";
import { MonoLabel } from "@/components/ui/MonoLabel";
import { DocBody } from "@/components/docs/DocBody";

export function SkillModal({
  source,
  entry,
  loading,
  error,
  pending,
  actionError,
  onClose,
  onInstall,
  onUpdate,
  onUninstall,
}: {
  source: SkillSource;
  entry: SkillEntry | null;
  loading: boolean;
  error: string | null;
  pending: string | null;
  actionError: string | null;
  onClose: () => void;
  onInstall: () => void;
  onUpdate: () => void;
  onUninstall: () => void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const installed = entry?.installed ?? null;
  const busy = pending !== null;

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
      <div data-testid="skill-modal-backdrop" className="absolute inset-0 bg-bg/70" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative z-10 flex max-h-[min(80vh,720px)] w-full max-w-[640px] flex-col overflow-hidden rounded-card border border-border bg-panel shadow-lg outline-none"
      >
        <header className="flex items-start gap-3 border-b border-border px-5 py-4">
          <div className="mr-auto flex min-w-0 flex-col gap-2">
            <h2 id={titleId} className="text-[15px] font-medium text-fg">
              {entry?.name ?? "Skill"}
            </h2>
            <div className="flex flex-wrap items-center gap-1.5">
              {installed ? <Flag tone="amber">Installed</Flag> : null}
              {entry?.tooLarge ? <Flag tone="red">Too large</Flag> : null}
              {entry?.goneUpstream ? <Flag tone="amber">Gone upstream</Flag> : null}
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
          {loading ? <p className="text-[13px] text-muted">Loading…</p> : null}
          {error ? <p className="text-[13px] text-red">{error}</p> : null}
          {entry ? (
            <>
              <DocBody body={entry.body} />
              <section className="flex flex-col gap-1.5">
                <MonoLabel>Files</MonoLabel>
                <ul className="flex flex-col gap-1 font-mono text-[12.5px] text-fg/90">
                  {entry.files.map((file) => (
                    <li key={file.path}>
                      {file.path} · {byteSize(file.size)}
                    </li>
                  ))}
                </ul>
              </section>
              <section className="flex flex-col gap-1.5">
                <MonoLabel>Source</MonoLabel>
                <p className="font-mono text-[12.5px] text-fg/90">
                  {source.owner}/{source.repo}
                  {source.catalogCommit ? ` @ ${shortSha(source.catalogCommit)}` : ""}
                </p>
              </section>
              <div className="flex flex-wrap gap-1.5">
                {!installed && !entry.tooLarge ? (
                  <Button disabled={busy} onClick={onInstall}>
                    {pending === "install" ? "Installing…" : "Install"}
                  </Button>
                ) : null}
                {installed?.updateAvailable ? (
                  <Button disabled={busy} onClick={onUpdate}>
                    {pending === "update" ? "Updating…" : "Update"}
                  </Button>
                ) : null}
                {installed ? (
                  <Button variant="ghost" disabled={busy} onClick={onUninstall}>
                    {pending === "uninstall" ? "Uninstalling…" : "Uninstall"}
                  </Button>
                ) : null}
              </div>
              {actionError ? <p className="text-[12px] text-red">{actionError}</p> : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
