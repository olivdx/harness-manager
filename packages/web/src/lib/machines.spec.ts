import { afterEach, describe, expect, it, vi } from "vitest";
import { centreUrl, severalMachines } from "./machines";

const answer = (body: unknown, status = 200) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("severalMachines", () => {
  it.each([
    [[], false],
    [[{ id: "local" }], false],
    [[{ id: "local" }, { id: "m2" }], true],
  ])("%j -> %s", async (machines, several) => {
    answer(machines);
    expect(await severalMachines()).toBe(several);
  });

  it("is false when the API cannot say, so the page around it still renders", async () => {
    answer({ error: "database is down" }, 503);
    expect(await severalMachines()).toBe(false);
  });
});

describe("centreUrl", () => {
  it.each([
    // The dashboard's container reaches the centre under a name that means nothing to a client.
    ["http://host.docker.internal:4000", "http://127.0.0.1:4000"],
    ["http://127.0.0.1:4100/", "http://127.0.0.1:4100"],
  ])("%s -> %s", (base, url) => {
    vi.stubEnv("HARNESS_API_BASE", base);
    expect(centreUrl()).toBe(url);
  });
});
