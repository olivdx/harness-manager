"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";

/** ⌘K / Ctrl+K focuses; Enter sets `?q=` on the current path (other params kept), empty clears it. */
export function SearchBox({ placeholder = "Search…" }: { placeholder?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const input = useRef<HTMLInputElement>(null);
  const q = params.get("q") ?? "";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function submit(value: string) {
    const next = new URLSearchParams(params.toString());
    const term = value.trim();
    if (term) next.set("q", term);
    else next.delete("q");
    const qs = next.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  }

  return (
    <label className="flex h-9 w-full max-w-80 items-center gap-2 rounded-lg border border-border bg-panel-2/40 pl-2.5 pr-1.5 text-muted transition-colors focus-within:border-accent">
      <Search aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
      <input
        ref={input}
        key={q}
        type="search"
        aria-label="Search"
        defaultValue={q}
        placeholder={placeholder}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submit(e.currentTarget.value);
          } else if (e.key === "Escape") {
            e.currentTarget.blur();
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
      />
      <kbd className="rounded-md bg-panel-2 px-1.5 py-0.5 font-mono text-[11px] font-medium leading-4 text-fg/80">
        ⌘K
      </kbd>
    </label>
  );
}
