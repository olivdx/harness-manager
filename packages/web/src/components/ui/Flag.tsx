import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** A small flag beside a status pill, in the same dotted-chip style (Stale, Regressed, Edited). */
export function Flag({ tone, title, children }: { tone: "amber" | "red"; title?: string; children: ReactNode }) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-bg/60 px-2 py-0.5 text-[11px] font-medium leading-4",
        tone === "amber" ? "text-amber" : "text-red",
      )}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}
