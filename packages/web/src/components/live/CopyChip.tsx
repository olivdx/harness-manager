"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/cn";

type Result = "copied" | "failed" | null;

/**
 * A chip that copies `text` to the clipboard (`label` is what it shows, by default the text itself) and says "Copied" for a moment. Where the
 * clipboard is unavailable (no permission, or a non-secure origin) it says so instead of throwing.
 */
export function CopyChip({ text, label }: { text: string; label?: string }) {
  const [result, setResult] = useState<Result>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    let next: Result = "copied";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      next = "failed";
    }
    setResult(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setResult(null), 1500);
  }

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        onClick={copy}
        title={label ? undefined : `Copy “${text}”`}
        className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-panel px-2.5 font-mono text-[12px] text-fg/90 transition-colors hover:bg-panel-2 [&_svg]:size-3.5 [&_svg]:shrink-0"
      >
        {result === "copied" ? (
          <Check aria-hidden className="text-green" strokeWidth={2} />
        ) : (
          <Copy aria-hidden className="text-muted" strokeWidth={1.75} />
        )}
        {label ?? text}
      </button>
      <span
        role="status"
        className={cn(
          "pointer-events-none absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 whitespace-nowrap text-[11px] font-medium text-fg",
          result && "rounded-md border border-border bg-panel-2 px-1.5 py-0.5",
        )}
      >
        {result === "copied" ? "Copied" : result === "failed" ? "Copy unavailable" : null}
      </span>
    </span>
  );
}
