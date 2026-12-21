// @vitest-environment node
import { createServer } from "node:net";
import { describe, it, expect, vi, afterEach } from "vitest";

type ApiModule = typeof import("./api");

/** Imports a fresh copy of the client so it reads HARNESS_API_BASE at load time. */
async function loadApi(base?: string): Promise<ApiModule> {
  vi.resetModules();
  vi.stubEnv("HARNESS_API_BASE", base);
  return import("./api");
}

/** A localhost port that was free a moment ago and has nothing listening on it. */
async function closedPort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address() as { port: number };
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("api client", () => {
  it("defaults the base to http://127.0.0.1:4000", async () => {
    const api = await loadApi();
    expect(api.apiBase()).toBe("http://127.0.0.1:4000");
  });

  it("reads HARNESS_API_BASE at request time, not import time", async () => {
    const api = await loadApi("http://first.test");
    const fetchMock = vi.fn(async () => json([]));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("HARNESS_API_BASE", "http://second.test");
    await api.listRepos();
    expect(fetchMock).toHaveBeenCalledWith("http://second.test/repos", { cache: "no-store" });
  });

  it("get against a closed port throws ApiUnreachableError carrying the URL", async () => {
    const base = `http://127.0.0.1:${await closedPort()}`;
    const api = await loadApi(base);
    const err = await api.get("/repos").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(api.ApiUnreachableError);
    expect((err as InstanceType<ApiModule["ApiUnreachableError"]>).url).toBe(`${base}/repos`);
    expect((err as Error).message).toBe(`API unreachable at ${base}/repos`);
  });

  it("requests with cache: no-store and returns the parsed body", async () => {
    const api = await loadApi("http://api.test");
    const fetchMock = vi.fn(async () => json([{ id: "r1", name: "demo" }]));
    vi.stubGlobal("fetch", fetchMock);
    const repos = await api.listRepos();
    expect(fetchMock).toHaveBeenCalledWith("http://api.test/repos", { cache: "no-store" });
    expect(repos[0]?.name).toBe("demo");
  });

  it("a non-2xx response throws ApiError with status, url and the body's error", async () => {
    const api = await loadApi("http://api.test");
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "days must be 14 or 30" }, 400)));
    const err = await api.runStats("r1", 14).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(api.ApiError);
    const e = err as InstanceType<ApiModule["ApiError"]>;
    expect(e.status).toBe(400);
    expect(e.url).toBe("http://api.test/repos/r1/stats/runs?days=14");
    expect(e.message).toBe("days must be 14 or 30");
  });

  it("single-item fetchers return null on 404", async () => {
    const api = await loadApi("http://api.test");
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "not found" }, 404)));
    expect(await api.repo("nope")).toBeNull();
    expect(await api.session("nope")).toBeNull();
    expect(await api.run("nope")).toBeNull();
    expect(await api.doc("r1", "nope")).toBeNull();
  });

  it("list fetchers do not swallow a 404", async () => {
    const api = await loadApi("http://api.test");
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "repo not found" }, 404)));
    await expect(api.features("nope")).rejects.toMatchObject({ status: 404, message: "repo not found" });
  });

  it.each([
    ["live()", (a: ApiModule) => a.live(), "/live"],
    ["live(repoId)", (a: ApiModule) => a.live("r1"), "/repos/r1/live"],
    ["repo", (a: ApiModule) => a.repo("r1"), "/repos/r1"],
    ["features", (a: ApiModule) => a.features("r1"), "/repos/r1/features"],
    ["runStats", (a: ApiModule) => a.runStats("r1", 30), "/repos/r1/stats/runs?days=30"],
    ["notes", (a: ApiModule) => a.notes("r1"), "/repos/r1/notes"],
    ["decisions", (a: ApiModule) => a.decisions("r1"), "/repos/r1/decisions"],
    ["agents", (a: ApiModule) => a.agents("r1"), "/repos/r1/agents"],
    ["docs", (a: ApiModule) => a.docs("r1"), "/repos/r1/docs"],
    ["doc", (a: ApiModule) => a.doc("r1", "a b"), "/repos/r1/docs/a%20b"],
    ["sessions", (a: ApiModule) => a.sessions("r1"), "/repos/r1/sessions"],
    ["session", (a: ApiModule) => a.session("s1"), "/sessions/s1"],
    ["run", (a: ApiModule) => a.run("u1"), "/runs/u1"],
    ["featureTimeline", (a: ApiModule) => a.featureTimeline("f1"), "/features/f1/timeline"],
  ])("%s requests %s", async (_name, call, path) => {
    const api = await loadApi("http://api.test");
    const fetchMock = vi.fn(async () => json({}));
    vi.stubGlobal("fetch", fetchMock);
    await call(api);
    expect(fetchMock).toHaveBeenCalledWith(`http://api.test${path}`, { cache: "no-store" });
  });
});

describe("stringList", () => {
  it("keeps the strings of an array and ignores anything else", async () => {
    const { stringList } = await loadApi();
    expect(stringList(["Read", "Bash"])).toEqual(["Read", "Bash"]);
    expect(stringList(["F01", 2, null, "F02"])).toEqual(["F01", "F02"]);
    expect(stringList(null)).toEqual([]);
    expect(stringList({ 0: "x" })).toEqual([]);
  });
});
