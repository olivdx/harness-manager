"use client";

import { useMemo, useState } from "react";
import { Store } from "lucide-react";
import type { SkillEntry, SkillEntrySummary, SkillSource } from "@/lib/api";
import { relativeTime, shortSha } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { AddSourceForm } from "./AddSourceForm";
import { SkillCard } from "./SkillCard";
import { SkillModal } from "./SkillModal";

export type ActionResult<T = null> = { ok: true; data: T } | { ok: false; error: string };

export interface MarketplaceActions {
  addSource(url: string, name?: string): Promise<ActionResult>;
  refreshSource(sourceId: string): Promise<ActionResult>;
  removeSource(sourceId: string): Promise<ActionResult>;
  install(sourceId: string, dir: string, catalogCommit: string): Promise<ActionResult>;
  installAll(sourceId: string, catalogCommit: string): Promise<ActionResult>;
  update(key: string, catalogCommit: string): Promise<ActionResult>;
  uninstall(key: string): Promise<ActionResult>;
  loadEntry(sourceId: string, dir: string): Promise<ActionResult<SkillEntry>>;
}

type Filter = "all" | "installed" | "updates";

function matchesQuery(entry: SkillEntrySummary, query: string): boolean {
  if (!query) return true;
  const hay = `${entry.name} ${entry.description}`.toLowerCase();
  return hay.includes(query);
}

function matchesFilter(entry: SkillEntrySummary, filter: Filter): boolean {
  if (filter === "installed") return entry.installed !== null;
  if (filter === "updates") return Boolean(entry.installed?.updateAvailable);
  return true;
}

function sourceHeader(source: SkillSource, now: number): string {
  const path = source.path || ".";
  const sha = source.catalogCommit ? ` @ ${shortSha(source.catalogCommit)}` : "";
  const fetched = source.fetchedAt ? ` · fetched ${relativeTime(source.fetchedAt, now)}` : "";
  return `${source.owner}/${source.repo} · ${path} · ${source.ref}${sha}${fetched}`;
}

export function Marketplace({ sources, actions }: { sources: SkillSource[]; actions: MarketplaceActions }) {
  const now = Date.now();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [pending, setPending] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<{ source: SkillSource; dir: string } | null>(null);
  const [modalEntry, setModalEntry] = useState<SkillEntry | null>(null);
  const [modalLoading, setModalLoading] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const installedCount = sources.reduce((n, s) => n + s.entries.filter((e) => e.installed).length, 0);
  const updateCount = sources.reduce(
    (n, s) => n + s.entries.filter((e) => e.installed?.updateAvailable).length,
    0,
  );
  const needle = query.trim().toLowerCase();

  const visible = useMemo(
    () =>
      sources.map((source) => ({
        source,
        entries: source.entries.filter((e) => matchesQuery(e, needle) && matchesFilter(e, filter)),
      })),
    [sources, needle, filter],
  );

  async function run(key: string, work: () => Promise<ActionResult<unknown>>) {
    setPending(key);
    setErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const result = await work();
      if (!result.ok) setErrors((prev) => ({ ...prev, [key]: result.error }));
      return result;
    } finally {
      setPending(null);
    }
  }

  async function openCard(source: SkillSource, dir: string) {
    setOpen({ source, dir });
    setModalEntry(null);
    setModalError(null);
    setModalLoading(true);
    const result = await actions.loadEntry(source.id, dir);
    setModalLoading(false);
    if (result.ok) setModalEntry(result.data);
    else setModalError(result.error);
  }

  function closeModal() {
    setOpen(null);
    setModalEntry(null);
    setModalError(null);
  }

  return (
    <div className="flex flex-col gap-5">
      <AddSourceForm
        pending={pending === "add"}
        error={errors.add ?? null}
        onSubmit={(url, name) => {
          void run("add", () => actions.addSource(url, name));
        }}
      />

      {sources.length === 0 ? (
        <EmptyState icon={<Store />} title="No skill sources">
          Paste a GitHub link to add a source.
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search skills…"
              className="h-8 min-w-[220px] flex-1 rounded-lg border border-border bg-panel-2 px-3 text-[13px] text-fg outline-none placeholder:text-muted"
            />
            <div className="flex flex-wrap gap-1.5">
              <Button variant={filter === "all" ? "default" : "ghost"} onClick={() => setFilter("all")}>
                All
              </Button>
              <Button variant={filter === "installed" ? "default" : "ghost"} onClick={() => setFilter("installed")}>
                {`Installed (${installedCount})`}
              </Button>
              <Button variant={filter === "updates" ? "default" : "ghost"} onClick={() => setFilter("updates")}>
                {`Updates (${updateCount})`}
              </Button>
            </div>
          </div>

          {visible.map(({ source, entries }) => {
            const catalogReady = source.catalogCommit !== null;
            return (
              <section key={source.id} className="flex flex-col gap-3">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="mr-auto min-w-0">
                    <h2 className="text-[15px] font-medium text-fg">{source.name}</h2>
                    <p className="font-mono text-[12px] text-muted">{sourceHeader(source, now)}</p>
                    {errors[`source:${source.id}`] ? (
                      <p className="text-[12px] text-red">{errors[`source:${source.id}`]}</p>
                    ) : null}
                  </div>
                  {catalogReady ? (
                    <Button
                      disabled={pending !== null}
                      onClick={() => {
                        void run(`source:${source.id}`, () => actions.installAll(source.id, source.catalogCommit!));
                      }}
                    >
                      {pending === `source:${source.id}` ? "Installing…" : "Install all"}
                    </Button>
                  ) : (
                    <Button
                      disabled={pending !== null}
                      onClick={() => {
                        void run(`source:${source.id}`, () => actions.refreshSource(source.id));
                      }}
                    >
                      {pending === `source:${source.id}` ? "Loading…" : "Load catalog"}
                    </Button>
                  )}
                  {catalogReady ? (
                    <Button
                      variant="ghost"
                      disabled={pending !== null}
                      onClick={() => {
                        void run(`refresh:${source.id}`, () => actions.refreshSource(source.id));
                      }}
                    >
                      {pending === `refresh:${source.id}` ? "Refreshing…" : "Refresh"}
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    disabled={pending !== null}
                    onClick={() => {
                      if (!window.confirm("Remove this source?")) return;
                      void run(`remove:${source.id}`, () => actions.removeSource(source.id));
                    }}
                  >
                    {pending === `remove:${source.id}` ? "Removing…" : "Remove source"}
                  </Button>
                </div>
                {errors[`refresh:${source.id}`] ? (
                  <p className="text-[12px] text-red">{errors[`refresh:${source.id}`]}</p>
                ) : null}
                {errors[`remove:${source.id}`] ? (
                  <p className="text-[12px] text-red">{errors[`remove:${source.id}`]}</p>
                ) : null}
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {entries.map((entry) => {
                    const key = `${source.id}:${entry.dir}`;
                    return (
                      <SkillCard
                        key={key}
                        entry={entry}
                        pending={pending === `install:${key}` ? "install" : pending === `update:${key}` ? "update" : pending === `uninstall:${key}` ? "uninstall" : null}
                        error={errors[`install:${key}`] ?? errors[`update:${key}`] ?? errors[`uninstall:${key}`] ?? null}
                        onOpen={() => {
                          void openCard(source, entry.dir);
                        }}
                        onInstall={() => {
                          if (!source.catalogCommit) return;
                          void run(`install:${key}`, () => actions.install(source.id, entry.dir, source.catalogCommit!));
                        }}
                        onUpdate={() => {
                          if (!source.catalogCommit || !entry.installed) return;
                          void run(`update:${key}`, () => actions.update(entry.installed!.key, source.catalogCommit!));
                        }}
                        onUninstall={() => {
                          if (!entry.installed) return;
                          if (!window.confirm("Uninstall this skill?")) return;
                          void run(`uninstall:${key}`, () => actions.uninstall(entry.installed!.key));
                        }}
                      />
                    );
                  })}
                </div>
              </section>
            );
          })}
        </>
      )}

      {open ? (
        <SkillModal
          source={open.source}
          entry={modalEntry}
          loading={modalLoading}
          error={modalError}
          pending={
            pending === `install:${open.source.id}:${open.dir}`
              ? "install"
              : pending === `update:${open.source.id}:${open.dir}`
                ? "update"
                : pending === `uninstall:${open.source.id}:${open.dir}`
                  ? "uninstall"
                  : null
          }
          actionError={
            errors[`install:${open.source.id}:${open.dir}`] ??
            errors[`update:${open.source.id}:${open.dir}`] ??
            errors[`uninstall:${open.source.id}:${open.dir}`] ??
            null
          }
          onClose={closeModal}
          onInstall={() => {
            if (!open.source.catalogCommit) return;
            void run(`install:${open.source.id}:${open.dir}`, () =>
              actions.install(open.source.id, open.dir, open.source.catalogCommit!),
            );
          }}
          onUpdate={() => {
            if (!open.source.catalogCommit || !modalEntry?.installed) return;
            void run(`update:${open.source.id}:${open.dir}`, () =>
              actions.update(modalEntry.installed!.key, open.source.catalogCommit!),
            );
          }}
          onUninstall={() => {
            if (!modalEntry?.installed) return;
            if (!window.confirm("Uninstall this skill?")) return;
            void run(`uninstall:${open.source.id}:${open.dir}`, () => actions.uninstall(modalEntry.installed!.key));
          }}
        />
      ) : null}
    </div>
  );
}
