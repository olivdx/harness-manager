import { pillFor, type PillKind, type PillTone } from "@/lib/pill";
import { cn } from "@/lib/cn";

const TONE: Record<PillTone, string> = {
  green: "text-green",
  blue: "text-blue",
  amber: "text-amber",
  red: "text-red",
  gray: "text-muted",
};

/** Dotted status pill: a coloured dot and label on a neutral, hairline-bordered chip. */
export function StatusPill({ kind, value, className }: { kind: PillKind; value: string; className?: string }) {
  const { label, tone } = pillFor(kind, value);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-bg/60",
        "px-1.5 py-0.5 text-[11px] font-medium leading-4",
        TONE[tone],
        className,
      )}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}
