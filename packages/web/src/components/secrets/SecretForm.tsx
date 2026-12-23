"use client";

import { useId, useState, type ChangeEvent, type FormEvent } from "react";
import type { SecretView } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

export interface SecretFormInput {
  name: string;
  description: string;
  /** Empty when editing: keep the current value. */
  value: string;
}

const FIELD =
  "w-full rounded-lg border border-border bg-panel-2 px-3 text-[13px] text-fg outline-none placeholder:text-muted focus-visible:border-accent";
const LABEL = "text-[12px] font-medium text-fg/80";
/** Core masks values from this length on (secrets/mask.ts). */
const MASKED_FROM = 8;
const HINT = "text-[12px] text-muted";

/** Adds a secret, or edits `editing`. The input lives here only, and is gone once the form closes. */
export function SecretForm({
  editing,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  editing: SecretView | null;
  pending: boolean;
  error: string | null;
  onSubmit: (input: SecretFormInput) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(editing?.name ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [value, setValue] = useState("");

  function changeName(e: ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const caret = input.selectionStart;
    // Set it on the element too, or React moves the caret to the end when it replaces the text.
    input.value = input.value.toUpperCase();
    input.setSelectionRange(caret, caret);
    setName(input.value);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!pending) onSubmit({ name, description, value });
  }

  function hintText(): string | null {
    const length = value.trim().length;
    if (length > 0 && length < MASKED_FROM) return `Values under ${MASKED_FROM} characters are not hidden in the output of checks`;
    if (!editing) return null;
    return editing.readable ? "Leave empty to keep the current value" : "The saved value can no longer be read. Enter it again.";
  }
  const hint = hintText();

  return (
    <Card className="p-4">
      <form onSubmit={submit} autoComplete="off" className="flex flex-col gap-3">
        <h2 className="text-[15px] font-medium text-fg">{editing ? `Edit ${editing.name}` : "Add secret"}</h2>
        {editing ? null : (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-name`} className={LABEL}>
              Name
            </label>
            <input
              id={`${id}-name`}
              value={name}
              onChange={changeName}
              placeholder="JIRA_TOKEN"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              required
              maxLength={64}
              className={`${FIELD} h-8 font-mono`}
            />
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-description`} className={LABEL}>
            Description
          </label>
          <input
            id={`${id}-description`}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What it is for, and what an agent needs to use it: service, URL, account"
            autoComplete="off"
            maxLength={500}
            className={`${FIELD} h-8`}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-value`} className={LABEL}>
            Value
          </label>
          <textarea
            id={`${id}-value`}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            rows={3}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            required={!editing}
            aria-describedby={hint ? `${id}-hint` : undefined}
            className={`${FIELD} py-2 font-mono`}
          />
          {hint ? (
            <p id={`${id}-hint`} className={HINT}>
              {hint}
            </p>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className="text-[12px] text-red">
            {error}
          </p>
        ) : null}
        <div className="flex gap-1.5">
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </Button>
          <Button variant="ghost" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
