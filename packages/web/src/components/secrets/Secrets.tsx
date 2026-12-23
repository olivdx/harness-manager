"use client";

import { useState } from "react";
import { KeyRound, Plus } from "lucide-react";
import type { SecretView } from "@/lib/api";
import { folderName, relativeTime } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Flag } from "@/components/ui/Flag";
import { SecretForm, type SecretFormInput } from "./SecretForm";

export type ActionResult = { ok: true; data: null } | { ok: false; error: string };

export interface SecretActions {
  addSecret(input: { name: string; description: string; value: string }): Promise<ActionResult>;
  updateSecret(name: string, input: { description: string; value?: string }): Promise<ActionResult>;
  removeSecret(name: string): Promise<ActionResult>;
}

/** The open form: the secret as it was when Edit was clicked, or null when adding one. */
interface OpenForm {
  editing: SecretView | null;
}

/**
 * The secrets table with its add/edit form. `secrets` is null while the API cannot be read: the table is
 * hidden and an open form stays. `now` (ms) dates the relative times.
 */
export function Secrets({
  secrets,
  now,
  actions,
}: {
  secrets: SecretView[] | null;
  now: number;
  actions: SecretActions;
}) {
  const [form, setForm] = useState<OpenForm | null>(null);
  /** "save", or the name of the secret being deleted. */
  const [pending, setPending] = useState<{ kind: "save" } | { kind: "delete"; name: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const busy = pending !== null;

  function show(next: OpenForm | null) {
    setForm(next);
    setFormError(null);
  }

  /** The action's error, or null when it worked. */
  async function attempt(work: () => Promise<ActionResult>): Promise<string | null> {
    try {
      const result = await work();
      return result.ok ? null : result.error;
    } catch {
      return "Request failed";
    } finally {
      setPending(null);
    }
  }

  async function save(editing: SecretView | null, { name, description, value }: SecretFormInput) {
    setPending({ kind: "save" });
    setFormError(null);
    const error = await attempt(() =>
      editing
        ? actions.updateSecret(editing.name, value === "" ? { description } : { description, value })
        : actions.addSecret({ name, description, value }),
    );
    if (error === null) show(null);
    else setFormError(error);
  }

  async function remove(name: string) {
    if (!window.confirm(`Delete ${name}? Agents can no longer read it.`)) return;
    setPending({ kind: "delete", name });
    setDeleteError(null);
    const error = await attempt(() => actions.removeSecret(name));
    if (error !== null) setDeleteError(error);
    else if (form?.editing?.name === name) show(null);
  }

  const columns: Array<Column<SecretView>> = [
    {
      key: "name",
      header: "Name",
      render: (s) => (
        <span className="flex items-center gap-2">
          <span className="font-mono text-[12.5px]">{s.name}</span>
          {s.readable ? null : (
            <Flag tone="amber" title="Saved with a key this machine does not have. Edit it and enter the value again.">
              Enter again
            </Flag>
          )}
        </span>
      ),
    },
    {
      key: "description",
      header: "Description",
      truncate: true,
      render: (s) => <span className="text-fg/80">{s.description}</span>,
    },
    {
      key: "lastUsed",
      header: "Last used",
      render: (s) =>
        s.lastUsedAt ? (
          <span className="block max-w-56 truncate text-fg/80" title={s.lastUsedIn ?? undefined}>
            {relativeTime(s.lastUsedAt, now)}
            {s.lastUsedIn ? ` · ${folderName(s.lastUsedIn)}` : ""}
          </span>
        ) : (
          <span className="text-muted">never</span>
        ),
    },
    {
      key: "actions",
      header: "",
      align: "right",
      render: (s) => (
        <span className="inline-flex gap-1.5">
          <Button aria-label={`Edit ${s.name}`} disabled={busy} onClick={() => show({ editing: s })}>
            Edit
          </Button>
          <Button
            variant="ghost"
            aria-label={`Delete ${s.name}`}
            disabled={busy}
            onClick={() => {
              void remove(s.name);
            }}
          >
            {pending?.kind === "delete" && pending.name === s.name ? "Deleting…" : "Delete"}
          </Button>
        </span>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      {form ? (
        <SecretForm
          key={form.editing?.name ?? ""}
          editing={form.editing}
          pending={pending?.kind === "save"}
          error={formError}
          onSubmit={(input) => {
            void save(form.editing, input);
          }}
          onCancel={() => show(null)}
        />
      ) : (
        <div>
          <Button disabled={busy} onClick={() => show({ editing: null })}>
            <Plus aria-hidden />
            Add secret
          </Button>
        </div>
      )}
      {deleteError ? (
        <p role="alert" className="text-[12px] text-red">
          {deleteError}
        </p>
      ) : null}
      {secrets ? (
        <Card className="p-2.5">
          <DataTable
            columns={columns}
            rows={secrets}
            rowKey={(s) => s.name}
            empty={
              <EmptyState icon={<KeyRound />} title="No secrets yet">
                Add a token that agents need, for example for Jira.
              </EmptyState>
            }
          />
        </Card>
      ) : null}
    </div>
  );
}
