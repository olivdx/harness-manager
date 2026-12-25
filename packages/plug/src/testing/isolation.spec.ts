import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { assertIsolated, assertTemporary } from "./isolation.js";

const inTemp = path.join(os.tmpdir(), "hm-plug-x");

it("refuses the real home, in this process and in a child", () => {
  expect(() => assertTemporary(os.homedir())).toThrow("outside");
  expect(() => assertTemporary(undefined)).toThrow("outside");
  expect(() => assertTemporary(os.tmpdir())).toThrow("outside");
  expect(() => assertTemporary(inTemp)).not.toThrow();
  const env = { PATH: process.env.PATH ?? "", SYSTEMROOT: process.env.SYSTEMROOT ?? "" };
  expect(() => assertIsolated({ ...env, HOME: os.homedir(), USERPROFILE: os.homedir() })).toThrow("outside");
  expect(() => assertIsolated({ ...env, HOME: inTemp, USERPROFILE: inTemp, HARNESS_SKILLS_DIR: os.homedir() })).toThrow("outside");
  expect(() => assertIsolated({ ...env, HOME: inTemp, USERPROFILE: inTemp })).not.toThrow();
});

it("has a temporary skills folder for whatever a test starts without one", () => {
  expect(() => assertTemporary(process.env.HARNESS_SKILLS_DIR)).not.toThrow();
});
