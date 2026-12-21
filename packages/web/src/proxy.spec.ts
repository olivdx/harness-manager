// @vitest-environment node
import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";

const request = (host: string) => new NextRequest("http://127.0.0.1:3000/repos/r1", { headers: { host } });

describe("proxy (Host allowlist)", () => {
  it("refuses a foreign Host with 403 before any page renders", async () => {
    const res = proxy(request("evil.example"));
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Forbidden host");
  });

  it("lets loopback hosts through", () => {
    for (const host of ["127.0.0.1:3000", "localhost:3000", "[::1]:3000"]) {
      const res = proxy(request(host));
      expect(res.status, host).toBe(200);
      expect(res.headers.get("x-middleware-next"), host).toBe("1");
    }
  });
});
