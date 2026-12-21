import type { ComponentProps } from "react";
import { cn } from "@/lib/cn";

/** Bordered panel on the content surface, 12px radius. Padding is the caller's. */
export function Card({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("rounded-card border border-border bg-panel", className)} {...props} />;
}
