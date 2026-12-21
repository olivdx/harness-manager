import type { ReactNode } from "react";
import { Card } from "./Card";

const grouped = new Intl.NumberFormat("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/** 1,284 below ten thousand, then 12.9K / 4.2M. */
function formatValue(value: ReactNode): ReactNode {
  if (typeof value !== "number") return value;
  return Math.abs(value) < 10_000 ? grouped.format(value) : compact.format(value);
}

/** `caption` with the first occurrence of `emphasis` set in bold primary text. */
function Caption({ caption, emphasis }: { caption: string; emphasis?: string }) {
  const at = emphasis ? caption.indexOf(emphasis) : -1;
  if (!emphasis || at < 0) {
    return (
      <>
        {caption}
        {emphasis ? <strong className="font-medium text-fg"> {emphasis}</strong> : null}
      </>
    );
  }
  return (
    <>
      {caption.slice(0, at)}
      <strong className="font-medium text-fg">{emphasis}</strong>
      {caption.slice(at + emphasis.length)}
    </>
  );
}

/**
 * Stat tile: a header (icon + label) over a large value and a caption.
 * `emphasis` names the part of `caption` to bold, e.g. caption "Runs in the last 30 days",
 * emphasis "last 30 days"; when absent from `caption` it is appended.
 */
export function StatCard({
  icon,
  label,
  value,
  caption,
  emphasis,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  caption: string;
  emphasis?: string;
}) {
  return (
    <Card className="flex flex-col">
      <div className="flex items-center gap-2.5 border-b border-border px-5 py-3.5">
        <span aria-hidden className="flex text-accent [&_svg]:size-[18px] [&_svg]:stroke-[1.75]">
          {icon}
        </span>
        <p className="text-[15px] font-medium text-fg">{label}</p>
      </div>
      <div className="flex flex-col gap-2 px-5 pb-5 pt-4">
        <p className="text-4xl font-semibold leading-none tracking-tight text-fg">{formatValue(value)}</p>
        <p className="text-sm text-muted">
          <Caption caption={caption} emphasis={emphasis} />
        </p>
      </div>
    </Card>
  );
}
