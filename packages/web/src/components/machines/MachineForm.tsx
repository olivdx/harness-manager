"use client";

import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

/** Adds a machine by name. */
export function MachineForm({
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  pending: boolean;
  error: string | null;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [name, setName] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!pending) onSubmit(name);
  }

  return (
    <Card className="p-4">
      <form onSubmit={submit} autoComplete="off" className="flex flex-col gap-3">
        <h2 className="text-[15px] font-medium text-fg">Add machine</h2>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-[12px] font-medium text-fg/80">
            Name
          </label>
          <input
            id={id}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="laptop"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            required
            maxLength={64}
            className="h-8 w-full rounded-lg border border-border bg-panel-2 px-3 text-[13px] text-fg outline-none placeholder:text-muted focus-visible:border-accent"
          />
        </div>
        {error ? (
          <p role="alert" className="text-[12px] text-red">
            {error}
          </p>
        ) : null}
        <div className="flex gap-1.5">
          <Button type="submit" disabled={pending}>
            {pending ? "Adding…" : "Add"}
          </Button>
          <Button variant="ghost" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
