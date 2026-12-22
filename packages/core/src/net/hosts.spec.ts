import { describe, expect, it } from "vitest";
import { isAllowedHost, isAllowedOrigin } from "./hosts.js";

describe("isAllowedHost", () => {
  it("allows loopback names and host.docker.internal, on any port", () => {
    for (const host of ["127.0.0.1:4000", "localhost", "[::1]:4000", "::1", "host.docker.internal:4000", "LOCALHOST:80", "[::1]"]) {
      expect(isAllowedHost(host), host).toBe(true);
    }
  });

  it("refuses other names and a missing or malformed Host", () => {
    for (const host of ["harness-api:4000", "evil.example", "localhost.evil.example", "", undefined, "localhost:abc", "[::1]x", "[::2]:4000"]) {
      expect(isAllowedHost(host), String(host)).toBe(false);
    }
  });
});

describe("isAllowedOrigin", () => {
  it("allows a missing Origin and http(s) loopback origins", () => {
    for (const origin of [undefined, "http://localhost:3000", "https://127.0.0.1", "http://[::1]:8080"]) {
      expect(isAllowedOrigin(origin), String(origin)).toBe(true);
    }
  });

  it("refuses foreign, opaque and non-http origins", () => {
    for (const origin of ["http://evil.example", "null", "file://", "http://localhost.evil.example", "ws://localhost:3000", ""]) {
      expect(isAllowedOrigin(origin), origin).toBe(false);
    }
  });
});
