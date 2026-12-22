"use client";

import type { SkillEntrySummary } from "@/lib/api";
import { byteSize } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Flag } from "@/components/ui/Flag";

export function SkillCard({
  entry,
  pending,
  error,
  onOpen,
  onInstall,
  onUpdate,
  onUninstall,
}: {
  entry: SkillEntrySummary;
  pending: string | null;
  error: string | null;
  onOpen: () => void;
  onInstall: () => void;
  onUpdate: () => void;
  onUninstall: () => void;
}) {
  const installed = entry.installed;
  const busy = pending !== null;

  return (
    <article className="flex flex-col gap-2 rounded-card border border-border bg-panel p-3">
      <button type="button" onClick={onOpen} className="flex flex-col gap-1.5 text-left">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium text-fg">{entry.name}</span>
          {installed ? <Flag tone="amber">Installed</Flag> : null}
          {entry.tooLarge ? <Flag tone="red">Too large</Flag> : null}
          {entry.goneUpstream ? <Flag tone="amber">Gone upstream</Flag> : null}
        </div>
        <p className="line-clamp-2 text-[12.5px] leading-5 text-muted">{entry.description}</p>
        <p className="font-mono text-[11px] text-muted">
          {entry.files.length} files · {byteSize(entry.totalSize)}
        </p>
      </button>
      <div className="mt-auto flex flex-wrap gap-1.5">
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
      {error ? <p className="text-[12px] text-red">{error}</p> : null}
    </article>
  );
}
