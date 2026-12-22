import { CodeBlock } from "./CodeBlock";
import { Markdown, type FencedCode } from "./Markdown";
import { MermaidDiagram } from "./MermaidDiagram";

/**
 * ```mermaid fences become diagrams, every other fence a CodeBlock. Neither has an outer margin, so
 * give fenced code the same rhythm as the paragraphs around it.
 */
function renderCode({ code, lang }: FencedCode) {
  return (
    <div className="my-3">
      {lang?.toLowerCase() === "mermaid" ? <MermaidDiagram code={code} /> : <CodeBlock code={code} lang={lang} />}
    </div>
  );
}

/** A doc's body as Markdown with fenced code in CodeBlock, or a muted note when the body is blank. */
export function DocBody({ body }: { body: string }) {
  if (!body.trim()) return <p className="text-[13px] text-muted">This doc is empty.</p>;
  return <Markdown body={body} renderCode={renderCode} />;
}
