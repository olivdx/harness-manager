import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { MonoLabel } from "./MonoLabel";

export interface Fact {
  label: string;
  value: ReactNode;
  /** Takes two grid columns where there is room (long values such as paths). */
  wide?: boolean;
}

/** Label/value pairs in a responsive grid: a Geist Mono uppercase label over each value. */
export function Facts({ items, className }: { items: Fact[]; className?: string }) {
  return (
    <dl className={cn("grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-6 gap-y-4", className)}>
      {items.map((f) => (
        <div key={f.label} className={cn("flex min-w-0 flex-col gap-1.5", f.wide && "sm:col-span-2")}>
          <dt>
            <MonoLabel>{f.label}</MonoLabel>
          </dt>
          <dd className="min-w-0 text-[13px] text-fg">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}
