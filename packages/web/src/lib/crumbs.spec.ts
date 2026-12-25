import { describe, it, expect } from "vitest";
import { pageCrumbs } from "./crumbs";

describe("pageCrumbs", () => {
  it.each([
    ["/", [{ label: "Overview" }]],
    ["/live", [{ label: "Live" }]],
    ["/secrets", [{ label: "Secrets" }]],
    ["/machines", [{ label: "Machines" }]],
    ["/sessions/s1", [{ label: "Session" }, { label: "s1" }]],
    ["/runs/run-9", [{ label: "Run" }, { label: "run-9" }]],
    ["/repos/r1", []],
    ["/repos/r1/tasks", [{ label: "Tasks" }]],
    ["/repos/r1/merge", [{ label: "Ready to merge" }]],
    ["/repos/r1/sessions", [{ label: "Sessions" }]],
    ["/repos/r1/decisions", [{ label: "Decisions" }]],
    ["/repos/r1/agents", [{ label: "Agents" }]],
    ["/repos/r1/config", [{ label: "Config" }]],
    ["/repos/r1/docs", [{ label: "Docs" }]],
    ["/repos/r1/docs/getting-started", [{ label: "Docs", href: "/repos/r1/docs" }, { label: "getting-started" }]],
    ["/repos/my%20repo/docs/a%20b", [{ label: "Docs", href: "/repos/my%20repo/docs" }, { label: "a b" }]],
    ["/somewhere/else", []],
  ])("%s", (pathname, expected) => {
    expect(pageCrumbs(pathname)).toEqual(expected);
  });

  it("keeps a malformed escape as written", () => {
    expect(pageCrumbs("/runs/%E0%A4%A")).toEqual([{ label: "Run" }, { label: "%E0%A4%A" }]);
  });
});
