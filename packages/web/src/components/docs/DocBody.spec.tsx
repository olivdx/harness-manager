import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DocBody } from "./DocBody";

const PLAN = [
  "# B+ Tree Storage Engine Implementation Plan",
  "",
  "**Goal:** Build a single-threaded key-value storage engine.",
  "",
  "- [ ] Step 1: write the failing test",
  "- [x] Step 2: run it",
  "",
  "```rust",
  "fn main() {",
  '    println!("hi");',
  "}",
  "```",
].join("\n");

describe("DocBody", () => {
  it("renders a plan body as markdown with its fenced code in a CodeBlock", () => {
    const { container } = render(<DocBody body={PLAN} />);
    expect(screen.getByRole("heading", { level: 1, name: "B+ Tree Storage Engine Implementation Plan" })).toBeInTheDocument();
    expect(screen.getByText("Goal:").tagName).toBe("STRONG");
    const [todo, done] = screen.getAllByRole("checkbox");
    expect(todo).not.toBeChecked();
    expect(done).toBeChecked();
    // CodeBlock: the language label (uppercased by CSS) and the code without its closing newline.
    expect(screen.getByText("rust")).toBeInTheDocument();
    expect(container.querySelector("pre code")?.textContent).toBe('fn main() {\n    println!("hi");\n}');
    expect(container.querySelector("pre")?.closest("div.rounded-lg")).not.toBeNull();
    expect(screen.queryByText("This doc is empty.")).not.toBeInTheDocument();
  });

  it.each([
    ["empty", ""],
    ["whitespace-only", "  \n\t\n "],
  ])("shows the empty message for an %s body and no markdown", (_label, body) => {
    const { container } = render(<DocBody body={body} />);
    expect(screen.getByText("This doc is empty.")).toBeInTheDocument();
    expect(container.querySelector("h1, h2, ul, ol, pre, table")).toBeNull();
  });
});
