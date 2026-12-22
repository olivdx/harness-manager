import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CodeBlock } from "./CodeBlock";

describe("CodeBlock", () => {
  it("renders the code text verbatim inside pre > code", () => {
    const code = "fn main() {\n    println!(\"hi\");\n}";
    const { container } = render(<CodeBlock code={code} lang="rust" />);
    const pre = container.querySelector("pre");
    const inner = pre?.querySelector("code");
    expect(pre).not.toBeNull();
    expect(inner).not.toBeNull();
    expect(inner?.textContent).toBe(code);
  });

  it("shows the language label only when lang is given", () => {
    const { rerender } = render(<CodeBlock code={"plain"} lang="rust" />);
    expect(screen.getByText("rust")).toBeInTheDocument();
    rerender(<CodeBlock code={"plain"} lang={null} />);
    expect(screen.queryByText("rust")).not.toBeInTheDocument();
  });

  it("trims a trailing newline so it does not add an empty last line", () => {
    const { container } = render(<CodeBlock code={"let x = 1;\n"} lang={null} />);
    const inner = container.querySelector("pre code");
    expect(inner?.textContent).toBe("let x = 1;");
  });
});
