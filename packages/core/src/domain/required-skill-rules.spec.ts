import { describe, expect, it } from "vitest";
import { DEFAULT_AGENTS } from "./default-agents.js";
import { OPERATING_RULES, UNMANAGED_RULES } from "./operating-rules.js";

const agent = (key: string) => DEFAULT_AGENTS.find((a) => a.key === key)!.instructions;

describe("required skills in the agents' instructions", () => {
  it("the operating rules say to declare them and to load them after claiming", () => {
    expect(OPERATING_RULES).toContain("After claiming a task, or resuming one in a new session, load every skill in its `requiredSkills`");
    expect(OPERATING_RULES).toContain("When you create a task, set `requiredSkills`");
    // An unregistered repo has no tasks.
    expect(UNMANAGED_RULES).not.toContain("requiredSkills");
  });

  it("the default planner declares them and the coder loads them", () => {
    expect(agent("planner")).toContain("requiredSkills");
    expect(agent("coder")).toMatch(/or resuming one in a new session, load every skill in its requiredSkills with harness_get_skill/);
  });
});
