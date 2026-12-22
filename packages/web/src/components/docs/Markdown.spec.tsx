import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Markdown } from "./Markdown";

describe("Markdown", () => {
  it("renders headings h1 to h4 at their levels", () => {
    render(<Markdown body={"# One\n\n## Two\n\n### Three\n\n#### Four"} />);
    expect(screen.getByRole("heading", { level: 1, name: "One" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Two" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Three" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 4, name: "Four" })).toBeInTheDocument();
  });

  it("renders bold, italic and inline code inside a paragraph", () => {
    const { container } = render(<Markdown body={"Some **bold**, *italic* and `code` text."} />);
    const p = container.querySelector("p");
    expect(p).toHaveTextContent("Some bold, italic and code text.");
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(screen.getByText("italic").tagName).toBe("EM");
    const code = screen.getByText("code");
    expect(code.tagName).toBe("CODE");
    expect(code.closest("pre")).toBeNull();
  });

  it("renders a blockquote", () => {
    const { container } = render(<Markdown body={"> **Note:** read this first."} />);
    expect(container.querySelector("blockquote")).toHaveTextContent("Note: read this first.");
  });

  it("renders unordered and ordered lists, nesting included", () => {
    render(<Markdown body={"- a\n  - a1\n  - a2\n- b\n\n1. first\n2. second"} />);
    const lists = screen.getAllByRole("list");
    const ul = lists.find((l) => l.tagName === "UL" && l.parentElement?.tagName !== "LI");
    const ol = lists.find((l) => l.tagName === "OL");
    expect(within(ul!).getAllByRole("listitem")).toHaveLength(4);
    const nested = within(ul!).getByText("a1").closest("ul");
    expect(nested?.parentElement?.tagName).toBe("LI");
    expect(within(ol!).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["first", "second"]);
  });

  it("renders task-list items as read-only checkboxes", () => {
    render(<Markdown body={"- [ ] todo\n- [x] done"} />);
    const [todo, done] = screen.getAllByRole("checkbox");
    expect(todo).not.toBeChecked();
    expect(done).toBeChecked();
    expect(todo).toBeDisabled();
    expect(done).toBeDisabled();
  });

  it("opens external links in a new tab and keeps internal links in place", () => {
    render(<Markdown body={"[site](https://example.com) and [doc](/repos/r1/docs/plan)"} />);
    const external = screen.getByRole("link", { name: "site" });
    expect(external).toHaveAttribute("href", "https://example.com");
    expect(external).toHaveAttribute("target", "_blank");
    expect(external).toHaveAttribute("rel", "noreferrer");
    const internal = screen.getByRole("link", { name: "doc" });
    expect(internal).toHaveAttribute("href", "/repos/r1/docs/plan");
    expect(internal).not.toHaveAttribute("target");
  });

  it("renders tables with header and body cells", () => {
    render(<Markdown body={"| Key | Value |\n| --- | --- |\n| page | 4096 |"} />);
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((c) => c.textContent)).toEqual(["Key", "Value"]);
    expect(within(table).getAllByRole("cell").map((c) => c.textContent)).toEqual(["page", "4096"]);
  });

  it("renders a horizontal rule", () => {
    render(<Markdown body={"above\n\n---\n\nbelow"} />);
    expect(screen.getByRole("separator")).toBeInTheDocument();
  });

  it("passes fenced code and its language to renderCode", () => {
    const renderCode = vi.fn(({ code, lang }: { code: string; lang: string | null }) => (
      <div data-testid="custom">{`${lang ?? "none"}:${code}`}</div>
    ));
    render(<Markdown body={"```rust\nfn main() {}\nlet x = 1;\n```\n\n```\nplain\n```"} renderCode={renderCode} />);
    expect(renderCode).toHaveBeenCalledTimes(2);
    expect(renderCode.mock.calls[0]?.[0]).toEqual({ code: "fn main() {}\nlet x = 1;", lang: "rust" });
    expect(renderCode.mock.calls[1]?.[0]).toEqual({ code: "plain", lang: null });
    expect(screen.getAllByTestId("custom").map((e) => e.textContent)).toEqual(["rust:fn main() {}\nlet x = 1;", "none:plain"]);
  });

  it("renders fenced code as pre > code when no renderCode is given", () => {
    const { container } = render(<Markdown body={"```ts\nconst a = 1;\n```"} />);
    const code = container.querySelector("pre > code");
    expect(code).toHaveTextContent("const a = 1;");
  });

  it("never injects raw HTML from the body", () => {
    const { container } = render(
      <Markdown body={'<script>alert(1)</script>\n\n<img src="x" onerror="alert(1)">\n\ntext <b>bold</b>'} />,
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
  });

  it("drops javascript: link targets", () => {
    render(<Markdown body={"[click](javascript:alert(1))"} />);
    const link = screen.getByText("click").closest("a");
    expect(link?.getAttribute("href") ?? "").not.toMatch(/^javascript:/i);
  });
});
