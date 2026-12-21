"use client";

import { Fragment } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { pageCrumbs, type Crumb } from "@/lib/crumbs";

/**
 * "Repos • alpha • Docs • intro": the layout's crumbs (`base`), then the current page's crumbs
 * from its path (lib/crumbs). The last crumb is the current page; earlier ones link when they can.
 */
export function Breadcrumb({ base }: { base: Crumb[] }) {
  const crumbs = [...base, ...pageCrumbs(usePathname() ?? "/")];
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 shrink">
      <ol className="flex min-w-0 items-center gap-2 text-[13px]">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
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
                  <span aria-current={last ? "page" : undefined} title={last ? c.label : undefined}>
                    {c.label}
                  </span>
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
