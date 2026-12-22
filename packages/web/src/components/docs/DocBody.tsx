import { CodeBlock } from "./CodeBlock";
import { Markdown, type FencedCode } from "./Markdown";

/** CodeBlock has no outer margin; give fenced code the same rhythm as the paragraphs around it. */
function renderCode(code: FencedCode) {
  return (
    <div className="my-3">
      <CodeBlock {...code} />
    </div>
  );
}

/** A doc's body as Markdown with fenced code in CodeBlock, or a muted note when the body is blank. */
export function DocBody({ body }: { body: string }) {
  if (!body.trim()) return <p className="text-[13px] text-muted">This doc is empty.</p>;
  return <Markdown body={body} renderCode={renderCode} />;
}
