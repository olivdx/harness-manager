import { Suspense } from "react";
import type { Crumb } from "@/lib/crumbs";
import { Breadcrumb } from "./Breadcrumb";
import { SearchBox } from "./SearchBox";

export type { Crumb };

/** Same footprint as SearchBox, shown while search params are unavailable (static prerender). */
function SearchBoxSlot() {
  return <div aria-hidden className="h-9 w-full max-w-80 rounded-lg border border-border bg-panel-2/40" />;
}

/** Breadcrumb (the layout's crumbs, then the page's) · search (⌘K) · "Live · 3s" refresh indicator. */
export function TopBar({ breadcrumb }: { breadcrumb: Crumb[] }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-4 border-b border-border px-5">
      <Breadcrumb base={breadcrumb} />
      <div className="flex min-w-0 flex-1 justify-start">
        <Suspense fallback={<SearchBoxSlot />}>
          <SearchBox />
        </Suspense>
      </div>
      <p className="flex shrink-0 items-center gap-2 text-[12px] text-muted" title="This page refreshes every 3 seconds">
        <span aria-hidden className="relative flex size-2">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-green/60 motion-reduce:hidden" />
          <span className="relative inline-flex size-2 rounded-full bg-green" />
        </span>
        Live · 3s
      </p>
    </header>
  );
}
