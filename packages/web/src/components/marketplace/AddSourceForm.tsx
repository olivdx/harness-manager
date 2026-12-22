"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";

export function AddSourceForm({
  pending,
  error,
  onSubmit,
}: {
  pending: boolean;
  error: string | null;
  onSubmit: (url: string, name?: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    const trimmedUrl = url.trim();
    if (!trimmedUrl) return;
    const trimmedName = name.trim();
    onSubmit(trimmedUrl, trimmedName ? trimmedName : undefined);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Paste a GitHub link…"
          className="h-8 min-w-[240px] flex-1 rounded-lg border border-border bg-panel-2 px-3 text-[13px] text-fg outline-none placeholder:text-muted"
        />
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name (optional)"
          className="h-8 w-40 rounded-lg border border-border bg-panel-2 px-3 text-[13px] text-fg outline-none placeholder:text-muted"
        />
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : "Add source"}
        </Button>
      </div>
      {error ? <p className="text-[12px] text-red">{error}</p> : null}
    </form>
  );
}
