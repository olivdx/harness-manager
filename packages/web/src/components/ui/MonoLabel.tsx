import type { ComponentProps } from "react";
import { cn } from "@/lib/cn";

/** Small uppercase, letter-spaced Geist Mono label (nav groups, section captions). */
export function MonoLabel({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn("font-mono text-[11px] font-medium uppercase leading-none tracking-[0.14em] text-muted", className)}
      {...props}
    />
  );
}
