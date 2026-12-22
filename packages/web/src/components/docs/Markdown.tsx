import type { ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/cn";

/** One fenced code block: its text without the closing newline, and the fence's language. */
export interface FencedCode {
  code: string;
  lang: string | null;
}

/** The slice of a hast node this file reads; react-markdown hands `node` over untyped enough. */
interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
}

function textOf(node: HastNode): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

/** The `<code>` inside a fenced block's `<pre>`, as code text and language (`language-x` class). */
function fencedCode(pre: HastNode | undefined): FencedCode {
  const code = pre?.children?.find((c) => c.type === "element" && c.tagName === "code");
  const classes = Array.isArray(code?.properties?.className) ? (code.properties.className as unknown[]) : [];
  const langClass = classes.find((c): c is string => typeof c === "string" && c.startsWith("language-"));
  return {
    code: code ? textOf(code).replace(/\n$/, "") : "",
    lang: langClass ? langClass.slice("language-".length) : null,
  };
}

const EXTERNAL = /^https?:\/\//i;

function PlainCode({ code, lang }: FencedCode) {
  return (
    <pre className="my-3 overflow-x-auto rounded-lg border border-border bg-panel-2/50 px-3.5 py-3 font-mono text-[12.5px] leading-5 text-fg/90">
      <code className={lang ? `language-${lang}` : undefined}>{code}</code>
    </pre>
  );
}

/**
 * A markdown string as GitHub-flavored Markdown (remark-gfm: tables, task lists, strikethrough,
 * autolinks) in the dashboard's dark tokens. Raw HTML in the body is never injected: react-markdown
 * shows it as escaped text, and its URL transform blanks `javascript:` and other unsafe link targets.
 * Fenced code goes through `renderCode` when given. No hooks, so it renders on the server too.
 */
export function Markdown({
  body,
  renderCode,
  className,
}: {
  body: string;
  renderCode?: (code: FencedCode) => ReactNode;
  className?: string;
}) {
  const components: Components = {
    h1: ({ node: _node, ...p }) => <h1 className="mb-3 mt-7 text-[20px] font-semibold leading-7 text-fg" {...p} />,
    h2: ({ node: _node, ...p }) => (
      <h2 className="mb-2.5 mt-7 border-b border-border pb-1.5 text-[16px] font-semibold leading-6 text-fg" {...p} />
    ),
    h3: ({ node: _node, ...p }) => <h3 className="mb-2 mt-5 text-[14px] font-semibold leading-6 text-fg" {...p} />,
    h4: ({ node: _node, ...p }) => <h4 className="mb-2 mt-4 text-[13px] font-semibold leading-6 text-fg" {...p} />,
    h5: ({ node: _node, ...p }) => <h5 className="mb-2 mt-4 text-[13px] font-medium leading-6 text-muted" {...p} />,
    h6: ({ node: _node, ...p }) => <h6 className="mb-2 mt-4 text-[13px] font-medium leading-6 text-muted" {...p} />,
    p: ({ node: _node, ...p }) => <p className="my-3" {...p} />,
    strong: ({ node: _node, ...p }) => <strong className="font-semibold text-fg" {...p} />,
    a: ({ node: _node, href, ...p }) => (
      <a
        href={href}
        className="text-accent underline-offset-2 hover:underline"
        {...(href && EXTERNAL.test(href) ? { target: "_blank", rel: "noreferrer" } : {})}
        {...p}
      />
    ),
    code: ({ node: _node, className: cls, ...p }) => (
      <code className={cn("rounded-[4px] bg-panel-2 px-1 py-px font-mono text-[12px] text-fg", cls)} {...p} />
    ),
    pre: ({ node }) => {
      const fenced = fencedCode(node as HastNode | undefined);
      return renderCode ? <>{renderCode(fenced)}</> : <PlainCode {...fenced} />;
    },
    blockquote: ({ node: _node, ...p }) => (
      <blockquote className="my-3 border-l-2 border-border pl-3.5 text-muted [&>p]:my-1.5" {...p} />
    ),
    ul: ({ node: _node, className: cls, ...p }) => (
      <ul
        className={cn(
          "my-3 list-disc pl-5 marker:text-muted [li>&]:my-1",
          cls?.includes("contains-task-list") && "list-none pl-0.5",
          cls,
        )}
        {...p}
      />
    ),
    ol: ({ node: _node, className: cls, ...p }) => (
      <ol className={cn("my-3 list-decimal pl-5 marker:text-muted [li>&]:my-1", cls)} {...p} />
    ),
    li: ({ node: _node, className: cls, ...p }) => <li className={cn("my-1 pl-0.5 [&>p]:my-1", cls)} {...p} />,
    input: ({ node: _node, type, checked, ...p }) =>
      type === "checkbox" ? (
        <input
          type="checkbox"
          checked={Boolean(checked)}
          disabled
          readOnly
          className="mr-2 size-3.5 translate-y-0.5 accent-accent"
          {...p}
        />
      ) : null,
    hr: ({ node: _node, ...p }) => <hr className="my-6 border-border" {...p} />,
    table: ({ node: _node, ...p }) => (
      <div className="my-3 overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-[12.5px]" {...p} />
      </div>
    ),
    thead: ({ node: _node, ...p }) => <thead className="bg-panel-2/50" {...p} />,
    th: ({ node: _node, ...p }) => (
      <th className="border-b border-border px-3 py-2 text-left font-medium text-muted" {...p} />
    ),
    td: ({ node: _node, ...p }) => <td className="border-t border-border px-3 py-2 align-top" {...p} />,
  };

  return (
    <div className={cn("min-w-0 text-[13px] leading-6 text-fg/90 [&>:first-child]:mt-0 [&>:last-child]:mb-0", className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {body}
      </ReactMarkdown>
    </div>
  );
}
