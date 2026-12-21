import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/cn";

type Variant = "default" | "ghost";

const BASE =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-3 " +
  "text-[13px] font-medium text-fg transition disabled:pointer-events-none disabled:opacity-50 " +
  "[&_svg]:size-3.5 [&_svg]:stroke-[1.75]";

const VARIANT: Record<Variant, string> = {
  default: "border-border bg-panel-2 hover:brightness-125",
  ghost: "border-border bg-transparent hover:bg-panel-2",
};

type Common = { variant?: Variant; className?: string; children: ReactNode };
type AsLink = Common & { href: string } & Omit<ComponentProps<typeof Link>, "href" | "className" | "children">;
type AsButton = Common & { href?: undefined } & Omit<ComponentProps<"button">, "className" | "children">;

/** Small bordered button; pass `href` to render a Next link with the same look. */
export function Button(props: AsLink | AsButton) {
  if (props.href !== undefined) {
    const { variant = "default", className, children, ...link } = props;
    return (
      <Link className={cn(BASE, VARIANT[variant], className)} {...link}>
        {children}
      </Link>
    );
  }
  const { variant = "default", className, children, href: _none, type = "button", ...button } = props;
  return (
    <button type={type} className={cn(BASE, VARIANT[variant], className)} {...button}>
      {children}
    </button>
  );
}
