import { beforeEach, describe, expect, it } from "vitest";
import { importVault, parseImportArgs, type ImportedSecret } from "./import-vault.js";

const entries = [
  { name: "A", value: "made-up-0001" },
  { name: "B", value: "made-up-0002" },
  { name: "C", value: "made-up-line-1\nmade-up-line-2\n" },
];

let posted: ImportedSecret[];
let lines: string[];
beforeEach(() => {
  posted = [];
  lines = [];
});

async function run(
  names: string[] | "all" | null,
  o: { existing?: string[]; fail?: Record<string, string> } = {},
): Promise<{ code: number; output: string }> {
  const code = await importVault({
    names,
    entries,
    existing: o.existing ?? [],
    post: async (e) => {
      const failure = o.fail?.[e.name];
      if (failure !== undefined) throw new Error(failure);
      posted.push(e);
    },
    log: (line) => lines.push(line),
  });
  const output = lines.join("\n");
  expect(output).not.toContain("made-up");
  return { code, output };
}

const postedNames = () => posted.map((e) => e.name);

describe("importVault", () => {
  it("without names lists them and how to choose, and posts nothing", async () => {
    const { code, output } = await run(null, { existing: ["B"] });
    expect(code).toBe(0);
    expect(posted).toEqual([]);
    expect(lines).toContain("  A");
    expect(lines).toContain("  B (already in the harness)");
    expect(output).toContain("pnpm secrets:import-vault A");
    expect(output).toContain("--all");
  });

  it("posts the chosen names once, with a description", async () => {
    const { code, output } = await run(["C", "A", "C"]);
    expect(code).toBe(0);
    expect(posted).toEqual([
      { name: "A", description: "Imported from vault-mcp", value: "made-up-0001" },
      { name: "C", description: "Imported from vault-mcp", value: "made-up-line-1\nmade-up-line-2\n" },
    ]);
    expect(output).toMatch(/imported A\b/);
  });

  it("posts all, but skips and reports existing names", async () => {
    const { code, output } = await run("all", { existing: ["B", "Z"] });
    expect(code).toBe(0);
    expect(postedNames()).toEqual(["A", "C"]);
    expect(output).toMatch(/skipped B/);
  });

  it("posts nothing when a chosen name is unknown", async () => {
    const { code, output } = await run(["A", "NOPE"]);
    expect(code).toBe(1);
    expect(posted).toEqual([]);
    expect(output).toContain("NOPE");
  });

  it("reports a failed post and continues", async () => {
    const { code, output } = await run("all", { fail: { A: "server said no" } });
    expect(code).toBe(1);
    expect(postedNames()).toEqual(["B", "C"]);
    expect(output).toMatch(/failed A: server said no/);
  });

  it("withholds a failure that quotes the value or a line of it", async () => {
    const { code, output } = await run("all", { fail: { A: "bad made-up-0001", C: "bad made-up-line-2" } });
    expect(code).toBe(1);
    expect(output).toMatch(/failed A: .*withheld/);
    expect(output).toMatch(/failed C: .*withheld/);
  });
});

describe("parseImportArgs", () => {
  it.each([
    [[], { names: null }],
    [["--"], { names: null }],
    [["A", "B"], { names: ["A", "B"] }],
    [["--", "A"], { names: ["A"] }],
    [["--all"], { names: "all" }],
    [["--all", "A"], null],
    [["--force"], null],
  ])("%j", (argv, expected) => {
    expect(parseImportArgs(argv)).toEqual(expected);
  });
});
