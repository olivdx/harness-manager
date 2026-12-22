"use client";

import { useEffect, useId, useState } from "react";
import type { Mermaid } from "mermaid";
import { CodeBlock } from "./CodeBlock";

type DiagramState = { kind: "pending" } | { kind: "done"; svg: string } | { kind: "failed"; message: string };

let loading: Promise<Mermaid> | null = null;

/**
 * Mermaid is large and needs the DOM, so it is imported on first use in the browser and set up once.
 * `strict` makes mermaid sanitize labels and refuse click handlers in the diagram source.
 */
function loadMermaid(): Promise<Mermaid> {
  loading ??= import("mermaid")
    .then(({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "dark",
        fontFamily: "var(--font-inter), ui-sans-serif, system-ui, sans-serif",
        themeVariables: {
          darkMode: true,
          background: "transparent",
          fontSize: "13px",
          primaryColor: "#242426",
          primaryTextColor: "#ffffff",
          primaryBorderColor: "#3a3a3e",
          secondaryColor: "#1a1a1d",
          tertiaryColor: "#111113",
          lineColor: "#9d9ca1",
          textColor: "#ffffff",
          edgeLabelBackground: "#111113",
        },
      });
      return mermaid;
    })
    .catch((e: unknown) => {
      loading = null;
      throw e;
    });
  return loading;
}

/**
 * A ```mermaid fence drawn as a diagram. The source shows in a CodeBlock until the SVG is ready, and
 * stays there with a "Mermaid: …" line when the source does not parse.
 */
export function MermaidDiagram({ code }: { code: string }) {
  // useId gives ":r1:"-style ids; mermaid uses the id as a CSS selector, so keep letters, digits, _ and -.
  const id = `mermaid-${useId().replace(/[^\w-]/g, "")}`;
  const [state, setState] = useState<DiagramState>({ kind: "pending" });

  useEffect(() => {
    let current = true;
    setState({ kind: "pending" });
    loadMermaid()
      .then(async (mermaid) => {
        await mermaid.parse(code);
        return mermaid.render(id, code);
      })
      .then(({ svg }) => {
        if (current) setState({ kind: "done", svg });
      })
      .catch((e: unknown) => {
        // A failed render can leave mermaid's scratch element behind in <body>.
        document.getElementById(`d${id}`)?.remove();
        if (current) setState({ kind: "failed", message: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      current = false;
    };
  }, [code, id]);

  if (state.kind === "done") {
    return (
      <div
        className="flex justify-center overflow-x-auto rounded-lg border border-border bg-panel-2/30 p-4 [&>svg]:h-auto"
        // Mermaid output, produced with securityLevel "strict" (labels sanitized).
        dangerouslySetInnerHTML={{ __html: state.svg }}
      />
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <CodeBlock code={code} lang="mermaid" />
      {state.kind === "failed" ? (
        // pre-wrap keeps mermaid's multi-line parse errors, whose "^" marker points at a column.
        <p className="whitespace-pre-wrap font-mono text-[11.5px] leading-5 text-muted">Mermaid: {state.message}</p>
      ) : null}
    </div>
  );
}
