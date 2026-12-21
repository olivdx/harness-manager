import type { Feature } from "../generated/prisma/client.js";
import { HarnessError } from "../errors.js";

const TRIVIAL_EXACT = new Set(["true", ":"]);
const LONE_PRINT = /^(echo|printf|write-host|write-output)(\s|$)/i;
const COMPOSITE = /\||;|&&|\|\|/;

export function assertMeaningfulVerification(command: string): void {
  const c = command.trim();
  const trivial =
    c === "" ||
    TRIVIAL_EXACT.has(c) ||
    /^exit\s+0$/i.test(c) ||
    (LONE_PRINT.test(c) && !COMPOSITE.test(c));
  if (trivial) {
    throw new HarnessError({
      code: "TRIVIAL_VERIFICATION",
      error: `Verification command ${JSON.stringify(command)} proves nothing.`,
      why: "A verification command must be able to fail; empty, `true`, `exit 0` or a bare `echo` always succeeds.",
      fix: "Provide a real command that exercises the behavior (e.g. `pnpm test`, or a script that exits non-zero on failure).",
    });
  }
}

export function assertEditable(current: Feature, nextVerification: string): void {
  if (current.state === "not_started" || current.state === "blocked") return;
  if (current.verification !== nextVerification) {
    throw new HarnessError({
      code: "VERIFICATION_LOCKED",
      error: `Feature ${current.key} is ${current.state}; its verification command cannot change.`,
      why: "Changing the verification after work started would let a task redefine its own success criteria.",
      fix: "Keep the existing verification command, or ask the user to reset the feature before changing it.",
    });
  }
  throw new HarnessError({
    code: "INVALID_STATE",
    error: `Feature ${current.key} is ${current.state}; it can only be edited while not_started or blocked.`,
    why: "Edits to an in-flight or finished feature would conflict with the claimed work.",
    fix: "Finish the task via harness_verify_feature / harness_handoff, or ask the user to reset it, then edit.",
  });
}

export function assertNoDependencyCycle(
  all: Array<{ key: string; dependsOn: string[] }>,
  key: string,
  dependsOn: string[],
): void {
  const graph = new Map(all.map((f) => [f.key, f.dependsOn]));
  graph.set(key, dependsOn);
  const fail = (path: string[]): never => {
    throw new HarnessError({
      code: "VALIDATION",
      error: `Dependency cycle: ${path.join(" → ")}.`,
      why: "Tasks that depend on each other (directly or transitively) can never become claimable.",
      fix: `Remove one dependency in the cycle from ${key}'s dependsOn and retry.`,
    });
  };
  if (dependsOn.includes(key)) fail([key, key]);
  const visited = new Set<string>();
  const dfs = (node: string, path: string[]): void => {
    for (const dep of graph.get(node) ?? []) {
      if (dep === key) fail([...path, key]);
      if (visited.has(dep)) continue;
      visited.add(dep);
      dfs(dep, [...path, dep]);
    }
  };
  dfs(key, [key]);
}
