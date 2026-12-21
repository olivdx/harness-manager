import { Fragment, Suspense } from "react";
import Link from "next/link";
import { SearchBox } from "./SearchBox";

export interface Crumb {
  label: string;
  href?: string;
}

/** Same footprint as SearchBox, shown while search params are unavailable (static prerender). */
function SearchBoxSlot() {
  return <div aria-hidden className="h-9 w-full max-w-80 rounded-lg border border-border bg-panel-2/40" />;
}

/** Breadcrumb · search (⌘K) · "Live · 3s" refresh indicator. */
export function TopBar({ breadcrumb }: { breadcrumb: Crumb[] }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-4 border-b border-border px-5">
      <nav aria-label="Breadcrumb" className="min-w-0 shrink">
        <ol className="flex min-w-0 items-center gap-2 text-[13px]">
          {breadcrumb.map((c, i) => {
            const last = i === breadcrumb.length - 1;
            return (
              <Fragment key={`${i}-${c.label}`}>
                {i > 0 ? (
                  <li aria-hidden className="text-muted/60">
                    •
                  </li>
                ) : null}
                <li className={last ? "truncate font-medium text-fg" : "shrink-0 text-muted"}>
                  {c.href && !last ? (
                    <Link href={c.href} className="transition-colors hover:text-fg">
                      {c.label}
                    </Link>
                  ) : (
                    <span aria-current={last ? "page" : undefined}>{c.label}</span>
                  )}
                </li>
              </Fragment>
            );
          })}
        </ol>
      </nav>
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
