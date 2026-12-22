import { describe, it, expect } from "vitest";
import { isAllowedHost } from "./host";

describe("isAllowedHost", () => {
  it.each([
    "localhost",
    "localhost:3000",
    "LOCALHOST:3000",
    "127.0.0.1",
    "127.0.0.1:3000",
    "[::1]",
    "[::1]:3000",
    "::1",
  ])("allows %s", (host) => {
    expect(isAllowedHost(host)).toBe(true);
  });

  it.each([
    "evil.example",
    "evil.example:3000",
    "127.0.0.1.evil.example",
    "localhost.evil.example:3000",
    "harness-web:3000",
    "harness-api:4000",
    "[::2]:3000",
    "[::1]x",
    "localhost:abc",
    "",
  ])("refuses %j", (host) => {
    expect(isAllowedHost(host)).toBe(false);
  });

  it("refuses a missing Host", () => {
    expect(isAllowedHost(null)).toBe(false);
    expect(isAllowedHost(undefined)).toBe(false);
  });
});
