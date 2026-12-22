import { MonoLabel } from "@/components/ui/MonoLabel";

/** Drop trailing newlines so a fenced block does not render a blank last line. */
function trimTrailingNewlines(code: string): string {
  return code.replace(/\n+$/, "");
}

/**
 * One fenced code block for doc pages. Props match Markdown's `renderCode`
 * signature so a page can pass this component through later.
 */
export function CodeBlock({ code, lang }: { code: string; lang: string | null }) {
  return (
    <div className="relative overflow-hidden rounded-lg border border-border bg-panel-2">
      {lang ? (
        <MonoLabel className="absolute right-2.5 top-2 tracking-[0.08em]">{lang}</MonoLabel>
      ) : null}
      <pre className="overflow-x-auto whitespace-pre px-3.5 py-3 font-mono text-[12.5px] leading-5 text-fg">
        <code>{trimTrailingNewlines(code)}</code>
      </pre>
    </div>
  );
}
