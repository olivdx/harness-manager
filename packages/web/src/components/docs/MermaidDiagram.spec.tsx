import { render, screen, waitFor } from "@testing-library/react";
import mermaid from "mermaid";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DocBody } from "./DocBody";
import { MermaidDiagram } from "./MermaidDiagram";

// jsdom cannot lay out SVG text, so the real mermaid cannot render here: stand in for it.
vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    parse: vi.fn(async () => true),
    render: vi.fn(async (id: string, code: string) => ({
      svg: `<svg data-testid="diagram" data-id="${id}"><text>${code.split("\n")[0]}</text></svg>`,
    })),
  },
}));

const render_ = vi.mocked(mermaid.render);

beforeEach(() => {
  render_.mockClear();
  vi.mocked(mermaid.parse).mockClear();
});

describe("MermaidDiagram", () => {
  it("renders the source with mermaid and shows the returned SVG in place of the source", async () => {
    const source = "graph TD\n  A --> B";
    const { container } = render(<MermaidDiagram code={source} />);
    // Until mermaid answers, the source stays readable in a code block.
    expect(container.querySelector("pre code")?.textContent).toBe(source);

    const svg = await screen.findByTestId("diagram");
    expect(svg).toHaveTextContent("graph TD");
    expect(render_).toHaveBeenCalledWith(expect.any(String), source);
    expect(container.querySelector("pre")).toBeNull();
  });

  it("initializes mermaid with strict security and no auto start", async () => {
    render(<MermaidDiagram code={"graph LR\n  X --> Y"} />);
    await screen.findByTestId("diagram");
    expect(mermaid.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ startOnLoad: false, securityLevel: "strict" }),
    );
  });

  it("keeps the source and adds a Mermaid: error line when rendering fails", async () => {
    render_.mockRejectedValueOnce(new Error("Parse error on line 2"));
    const source = "graph TD\n  A -->";
    const { container } = render(<MermaidDiagram code={source} />);
    expect(await screen.findByText("Mermaid: Parse error on line 2")).toBeInTheDocument();
    expect(container.querySelector("pre code")?.textContent).toBe(source);
    expect(screen.queryByTestId("diagram")).not.toBeInTheDocument();
  });

  it("gives two diagrams on one page different ids", async () => {
    render(
      <>
        <MermaidDiagram code={"graph TD\n  A --> B"} />
        <MermaidDiagram code={"graph TD\n  C --> D"} />
      </>,
    );
    expect(await screen.findAllByTestId("diagram")).toHaveLength(2);
    const ids = render_.mock.calls.map((c) => c[0]);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z][\w-]*$/);
  });

  it("renders again when the code changes", async () => {
    const { rerender } = render(<MermaidDiagram code={"graph TD\n  A --> B"} />);
    await screen.findByTestId("diagram");
    rerender(<MermaidDiagram code={"sequenceDiagram\n  A->>B: hi"} />);
    await waitFor(() => expect(screen.getByTestId("diagram")).toHaveTextContent("sequenceDiagram"));
    expect(render_).toHaveBeenLastCalledWith(expect.any(String), "sequenceDiagram\n  A->>B: hi");
  });
});

describe("DocBody fences", () => {
  it("sends a mermaid fence to MermaidDiagram and a ts fence to CodeBlock", async () => {
    const body = ["```Mermaid", "graph TD", "  A --> B", "```", "", "```ts", "const a = 1;", "```"].join("\n");
    const { container } = render(<DocBody body={body} />);
    expect(await screen.findByTestId("diagram")).toHaveTextContent("graph TD");
    expect(render_).toHaveBeenCalledWith(expect.any(String), "graph TD\n  A --> B");
    const codes = [...container.querySelectorAll("pre code")].map((c) => c.textContent);
    expect(codes).toEqual(["const a = 1;"]);
    expect(screen.getByText("ts")).toBeInTheDocument();
  });
});
