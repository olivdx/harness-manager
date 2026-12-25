"use client";

import { useState } from "react";
import { Monitor, Plus } from "lucide-react";
import type { MachineConnection, MachineView } from "@/lib/api";
import { clientWithVersion } from "@/lib/clients";
import { folderName, relativeTime } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { StatusPill } from "@/components/ui/StatusPill";
import { IssuedKey } from "./IssuedKey";
import { MachineForm } from "./MachineForm";

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** A machine's name with the key it just got. */
export interface NewKey {
  name: string;
  key: string;
}

export interface MachineActions {
  addMachine(name: string): Promise<ActionResult<NewKey>>;
  replaceKey(id: string): Promise<ActionResult<NewKey>>;
  revokeMachine(id: string): Promise<ActionResult<null>>;
}

/** The machine the centre runs on (core's LOCAL_MACHINE_ID). */
const LOCAL_MACHINE_ID = "local";

const muted = (text: string) => <span className="text-muted">{text}</span>;
const taskName = (t: MachineView["holding"][number]) => `${t.repo}/${t.key}`;

/** "alpha", or "alpha (wt-login)" for a worktree whose folder is not named after the repo. */
function worktreeText({ repoName, worktreePath }: MachineConnection["worktrees"][number]): string {
  const folder = folderName(worktreePath);
  return folder === repoName ? repoName : `${repoName} (${folder})`;
}

function Connections({ machine, now }: { machine: MachineView; now: number }) {
  return (
    <ul aria-label={`Connections of ${machine.name}`} className="flex flex-col gap-1 pb-3 text-[12.5px] text-muted">
      {machine.connections.map((c) => (
        <li key={c.id} className="break-words" title={c.worktrees.map((w) => w.worktreePath).join("\n") || undefined}>
          <span className="text-fg/90">{clientWithVersion(c.client)}</span>
          {` · ${c.worktrees.map(worktreeText).join(", ") || "No repo open"} · seen ${relativeTime(c.lastSeenAt, now)}`}
        </li>
      ))}
    </ul>
  );
}

function RevokeText({ machine }: { machine: MachineView }) {
  const released = machine.holding.filter((t) => t.state === "active" || t.state === "blocked");
  return (
    <>
      {machine.id === LOCAL_MACHINE_ID ? (
        <p className="text-amber">
          This is the machine the centre runs on. Revoking it cannot be undone from the dashboard, and the clients on it
          stop working.
        </p>
      ) : (
        <p>Its key stops working and its clients are disconnected at once. The code on it is not touched.</p>
      )}
      {released.length > 0 ? (
        <>
          <p>These tasks go back to Not started:</p>
          <ul className="flex flex-col gap-1 font-mono text-[12.5px]">
            {released.map((t) => (
              <li key={taskName(t)} className="break-all">
                {taskName(t)}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>No task goes back to Not started.</p>
      )}
    </>
  );
}

function NewKeyText({ machine }: { machine: MachineView }) {
  return machine.hasKey ? (
    <p>
      The old key stops working at once. Clients connected with the old key stop until they get the new key. The machine
      keeps its tasks and history.
    </p>
  ) : (
    <p>This machine has no key yet. Clients connected without a key are not affected.</p>
  );
}

/**
 * The machines table with its add form, confirmation dialogs and the card that shows a new key once.
 * `machines` is null while the API cannot be read: the table is hidden and everything open stays. `now` (ms)
 * dates the relative times.
 */
export function Machines({
  machines,
  now,
  centreUrl,
  actions,
}: {
  machines: MachineView[] | null;
  now: number;
  centreUrl: string;
  actions: MachineActions;
}) {
  const [adding, setAdding] = useState(false);
  /** The open dialog, with the machine as it was when its button was clicked. */
  const [dialog, setDialog] = useState<{ kind: "key" | "revoke"; machine: MachineView } | null>(null);
  const [issued, setIssued] = useState<NewKey | null>(null);
  const [pending, setPending] = useState(false);
  /** Of the form or the dialog: only one of them can send. */
  const [error, setError] = useState<string | null>(null);
  // While a key is on screen nothing may take its place: it cannot be shown again.
  const busy = pending || issued !== null;

  /** Runs an action; `done` gets its data when it worked. */
  async function attempt<T>(work: () => Promise<ActionResult<T>>, done: (data: T) => void) {
    setPending(true);
    setError(null);
    try {
      const result = await work();
      if (result.ok) done(result.data);
      else setError(result.error);
    } catch {
      setError("Request failed");
    } finally {
      setPending(false);
    }
  }

  function toggleForm(open: boolean) {
    setAdding(open);
    setError(null);
  }

  function openDialog(kind: "key" | "revoke", machine: MachineView) {
    setAdding(false);
    setError(null);
    setDialog({ kind, machine });
  }

  function closeDialog() {
    setDialog(null);
    setError(null);
  }

  function confirm({ kind, machine }: NonNullable<typeof dialog>) {
    if (kind === "revoke") return attempt(() => actions.revokeMachine(machine.id), closeDialog);
    return attempt(
      () => actions.replaceKey(machine.id),
      (key) => {
        closeDialog();
        setIssued(key);
      },
    );
  }

  const columns: Array<Column<MachineView>> = [
    {
      key: "name",
      header: "Machine",
      render: (m) => (
        <span className={`block max-w-56 truncate font-medium ${m.revokedAt ? "text-muted" : "text-fg"}`} title={m.name}>
          {m.name}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (m) => {
        if (m.revokedAt) return muted(`Revoked ${relativeTime(m.revokedAt, now)}`);
        if (m.connected) return <StatusPill kind="machine" value="connected" />;
        return m.lastSeenAt ? (
          <span className="text-fg/80">Seen {relativeTime(m.lastSeenAt, now)}</span>
        ) : (
          muted("Never connected")
        );
      },
    },
    {
      key: "key",
      header: "Key",
      render: (m) => (m.revokedAt ? muted("—") : m.hasKey ? <span className="text-fg/80">Issued</span> : muted("No key")),
    },
    {
      key: "tasks",
      header: "Tasks held",
      truncate: true,
      render: (m) =>
        m.holding.length > 0 ? <span className="text-fg/80">{m.holding.map(taskName).join(", ")}</span> : muted("—"),
    },
    {
      key: "actions",
      header: "",
      align: "right",
      render: (m) =>
        m.revokedAt ? null : (
          <span className="inline-flex gap-1.5">
            <Button aria-label={`New key for ${m.name}`} disabled={busy} onClick={() => openDialog("key", m)}>
              New key
            </Button>
            <Button
              variant="ghost"
              aria-label={`Revoke ${m.name}`}
              disabled={busy}
              onClick={() => openDialog("revoke", m)}
            >
              Revoke
            </Button>
          </span>
        ),
    },
  ];

  const rows = machines && [...machines.filter((m) => !m.revokedAt), ...machines.filter((m) => m.revokedAt)];
  // The tasks may change while the dialog is open.
  const shown = dialog && (machines?.find((m) => m.id === dialog.machine.id) ?? dialog.machine);

  return (
    <div className="flex flex-col gap-5">
      {issued ? (
        <IssuedKey name={issued.name} issuedKey={issued.key} centreUrl={centreUrl} onDone={() => setIssued(null)} />
      ) : null}
      {adding ? (
        <MachineForm
          pending={pending}
          error={error}
          onSubmit={(name) => {
            void attempt(
              () => actions.addMachine(name),
              (key) => {
                toggleForm(false);
                setIssued(key);
              },
            );
          }}
          onCancel={() => toggleForm(false)}
        />
      ) : (
        <div>
          <Button disabled={busy} onClick={() => toggleForm(true)}>
            <Plus aria-hidden />
            Add machine
          </Button>
        </div>
      )}
      {rows ? (
        <Card className="overflow-x-auto p-2.5">
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(m) => m.id}
            detail={(m) => (m.connections.length > 0 ? <Connections machine={m} now={now} /> : null)}
            empty={
              <EmptyState icon={<Monitor />} title="No machines yet">
                Add a machine to get a key for its clients.
              </EmptyState>
            }
          />
        </Card>
      ) : null}
      {dialog && shown ? (
        <ConfirmDialog
          title={dialog.kind === "key" ? `New key for ${shown.name}` : `Revoke ${shown.name}?`}
          confirmLabel={dialog.kind === "key" ? "Create new key" : "Revoke"}
          pendingLabel={dialog.kind === "key" ? "Creating…" : "Revoking…"}
          pending={pending}
          error={error}
          onConfirm={() => void confirm(dialog)}
          onCancel={closeDialog}
        >
          {dialog.kind === "key" ? <NewKeyText machine={shown} /> : <RevokeText machine={shown} />}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
