import { AsyncLocalStorage } from "node:async_hooks";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  ErrorCode,
  ListRootsRequestSchema,
  McpError,
  type ClientCapabilities,
  type Implementation,
  type Progress,
} from "@modelcontextprotocol/sdk/types.js";
import { HEADERS, MACHINE_METHOD, PROTOCOL_VERSION, serveOps, type MachineOps } from "@harness/core/machine";
import { z } from "zod";
import type { Snapshot } from "./cache.js";
import type { PlugConfig } from "./config.js";
import { NotSentError, httpFetch } from "./http.js";

/** In ms. */
export interface Timing {
  /** How long the agent's initialize waits for the centre. */
  start: number;
  /** How long a call waits for the centre to come back. */
  call: number;
  ping: number;
  /** Without an answered ping for this long, the centre is gone. */
  silent: number;
  /** Pause between attempts to connect: doubles from the first to the second. */
  retryMin: number;
  retryMax: number;
  /** One attempt to connect takes at most this long. */
  open: number;
}

export const TIMING: Timing = {
  start: 3000,
  call: 5000,
  ping: 30_000,
  silent: 90_000,
  retryMin: 1000,
  retryMax: 30_000,
  open: 15_000,
};

/** The largest delay a timer takes: the centre limits how long a tool runs, not the plug. */
const NO_TIMEOUT_MS = 2_147_483_647;
/** Time for the last bytes of an answer to be read after its connection ended. */
const LAST_WORDS_MS = 200;
/** When one request finds the session gone, time for the calls on their way to get their own answer. */
const OWN_ANSWER_MS = 1000;
const GOODBYE_MS = 1000;
const STOPPED_WITHIN_MS = 1500;
const MAX_REFUSAL_LENGTH = 500;

const Anything = z.object({}).passthrough();
const MachineRequest = z.object({ method: z.literal(MACHINE_METHOD), params: Anything });
const RpcFailure = z.object({ error: z.object({ message: z.string() }) });

/** The centre answered with an HTTP error, so nothing ran unless it is a 5xx other than 503. */
export class RefusedError extends Error {
  override name = "RefusedError";
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
  /** Trying again does not help: the key or the protocol is wrong. */
  get final(): boolean {
    return this.status === 401 || this.status === 400;
  }
}

/** The centre did not run the call. */
export class NotRunError extends Error {
  override name = "NotRunError";
}

/** The connection was lost after the call was sent. */
export class MaybeRunError extends Error {
  override name = "MaybeRunError";
}

export interface RequestOptions {
  signal: AbortSignal;
  onprogress?: (p: Progress) => void;
}

export interface LinkOptions {
  config: PlugConfig;
  ops: MachineOps;
  timing: Timing;
  log(line: string): void;
  onConnect(s: Snapshot): void;
}

/** The agent's client, as the centre gets to know it. */
export interface AgentInfo {
  client: Implementation;
  roots: ClientCapabilities["roots"];
  listRoots(params: Record<string, unknown> | undefined, signal: AbortSignal): Promise<Record<string, unknown>>;
}

interface Call {
  started: boolean;
  sent: boolean;
  /** The centre answered that it does not run this call. */
  refused: boolean;
  /** Settles when the centre began to answer, or never will. */
  answered: Promise<void>;
  /** The connection that carries the answer ended. */
  ended(): void;
}

/** What this machine does for the centre at the moment. */
class Work {
  private readonly running = new Map<Promise<unknown>, AbortController>();

  async run<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stop = new AbortController();
    const abort = () => stop.abort();
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort);
    const done = work(stop.signal);
    this.running.set(done, stop);
    try {
      return await done;
    } finally {
      this.running.delete(done);
      signal.removeEventListener("abort", abort);
    }
  }

  async stop(withinMs: number): Promise<void> {
    for (const stop of this.running.values()) stop.abort();
    await within(withinMs, Promise.allSettled(this.running.keys()));
  }
}

async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work.catch(() => {}), new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

/** One MCP session with the centre. Once it is over it stays over. */
class Connection {
  readonly over: Promise<Error>;
  private tellOver!: (why: Error) => void;
  /** Why it is over. */
  failure: Error | undefined;
  private leaving = false;
  private readonly client: Client;
  private readonly transport: StreamableHTTPClientTransport;
  private readonly calls = new AsyncLocalStorage<Call>();
  private heard = Date.now();
  private pinger: NodeJS.Timeout | undefined;

  constructor(
    private readonly o: LinkOptions,
    agent: AgentInfo,
    work: Work,
    private readonly onOver: (why: Error) => void,
  ) {
    this.over = new Promise((resolve) => (this.tellOver = resolve));
    const { config, ops } = o;
    this.transport = new StreamableHTTPClientTransport(new URL(`${config.url}/mcp`), {
      requestInit: {
        headers: {
          authorization: `Bearer ${config.key}`,
          [HEADERS.protocol]: String(PROTOCOL_VERSION),
          [HEADERS.maxParallel]: String(config.maxParallelRuns),
        },
      },
      fetch: (url, init) => this.fetch(url, init),
      // The centre reaches this machine only through the standing stream: keep opening it until the session is over.
      // When the centre stops, the stream ends and the first attempt to open it again tells.
      reconnectionOptions: { initialReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1.5, maxReconnectionDelay: 5000, maxRetries: Infinity },
    });
    this.client = new Client(agent.client, { capabilities: agent.roots ? { roots: agent.roots } : {} });
    const serve = serveOps(ops);
    this.client.setRequestHandler(MachineRequest, async (req, extra) => {
      const answer = await work.run(extra.signal, (signal) => serve(req.params, signal));
      // Whoever says goodbye has aborted this work: the centre must not take that for a result.
      return this.leaving ? new Promise<never>(() => {}) : (answer as Record<string, unknown>);
    });
    if (agent.roots) this.client.setRequestHandler(ListRootsRequestSchema, (req, extra) => agent.listRoots(req.params, extra.signal) as never);
  }

  async open(): Promise<Snapshot> {
    const { timing, config } = this.o;
    const deadline = setTimeout(() => this.end(new Error(`The centre did not answer within ${timing.open / 1000} s.`)), timing.open);
    try {
      await this.client.connect(this.transport, { timeout: timing.open });
      const [tools, prompts] = await Promise.all([this.list("tools"), this.list("prompts")]);
      this.heard = Date.now();
      this.pinger = setInterval(() => this.beat(), timing.ping);
      return { instructions: this.client.getInstructions(), tools, prompts };
    } catch (e) {
      this.end(e instanceof Error ? e : new Error(`Connecting to ${config.url} failed.`));
      throw this.failure;
    } finally {
      clearTimeout(deadline);
    }
  }

  private async list(what: "tools" | "prompts"): Promise<Snapshot["tools"]> {
    const all: Snapshot["tools"] = [];
    let cursor: unknown;
    do {
      const page = await this.client.request({ method: `${what}/list`, params: cursor === undefined ? {} : { cursor } }, Anything);
      all.push(...(page[what] as Snapshot["tools"]));
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return all;
  }

  /** Rejects with the centre's own error, NotRunError or MaybeRunError. */
  async request(method: string, params: Record<string, unknown> | undefined, opts: RequestOptions): Promise<Record<string, unknown>> {
    const call: Call = { started: false, sent: false, refused: false, answered: Promise.resolve(), ended: () => {} };
    const cut = new Promise<never>((_resolve, reject) => {
      call.ended = () => setTimeout(() => reject(new Error("the answer was cut off")), LAST_WORDS_MS);
    });
    cut.catch(() => {});
    try {
      return await this.calls.run(call, () =>
        Promise.race([this.client.request({ method, params }, Anything, { ...opts, timeout: NO_TIMEOUT_MS }), cut]),
      );
    } catch (e) {
      if (opts.signal.aborted) throw e;
      if (e instanceof McpError && !(this.failure && e.code === ErrorCode.ConnectionClosed)) throw asSent(e);
      if (this.failure) await within(OWN_ANSWER_MS, call.answered);
      if (!call.sent || call.refused) throw new NotRunError(e instanceof Error ? e.message : String(e));
      throw new MaybeRunError("The connection to the centre was lost after the call was sent.");
    }
  }

  async rootsChanged(): Promise<void> {
    await this.client.sendRootsListChanged();
  }

  /** Says goodbye, so that the centre ends the session at once instead of after 90 s. */
  async leave(): Promise<void> {
    if (this.failure) return;
    this.leaving = true;
    await within(GOODBYE_MS, this.transport.terminateSession());
    this.end(new Error("The agent closed."));
  }

  /** Aborts what this machine does for the centre and rejects every open call. */
  private end(why: Error): void {
    if (this.failure) return;
    this.failure = why;
    clearInterval(this.pinger);
    this.onOver(why);
    this.tellOver(why);
    void this.client.close().catch(() => {});
  }

  private beat(): void {
    const { silent } = this.o.timing;
    if (Date.now() - this.heard >= silent) return this.end(new Error(`The centre did not answer for ${silent / 1000} s.`));
    // A refused ping ends the connection in `fetch`.
    this.client.request({ method: "ping" }, Anything, { timeout: this.o.timing.silent }).then(
      () => (this.heard = Date.now()),
      () => {},
    );
  }

  /** Every request to the centre passes here, so this is where its absence shows first. */
  private async fetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
    const standing = init.method === "GET";
    // The first request made by `request` is the call itself; a cancellation may follow.
    const store = this.calls.getStore();
    const call = store?.started ? undefined : store;
    let answered = () => {};
    let signal = init.signal;
    if (call) {
      call.started = true;
      call.answered = new Promise((resolve) => (answered = resolve));
      const abort = new AbortController();
      // Only a call that was sent may live on: it must not reach the centre after it was given up.
      signal?.addEventListener("abort", () => (call.sent ? setTimeout(() => abort.abort(), OWN_ANSWER_MS) : abort.abort()));
      if (signal?.aborted) abort.abort();
      signal = abort.signal;
    }
    try {
      const res = await httpFetch(url, { ...init, signal }, {
        onSent: () => {
          if (call) call.sent = true;
        },
        onEnd: () => call?.ended(),
      });
      if (res.status < 400 || (standing && res.status === 405)) return res;
      if (call) call.refused = res.status < 500 || res.status === 503;
      throw new RefusedError(res.status, refusal(res.status, await res.text()));
    } catch (e) {
      const refused = e instanceof NotSentError && e.code === "ECONNREFUSED";
      const unknown = e instanceof RefusedError && (e.status === 404 || e.status === 401);
      if ((refused || unknown) && !this.leaving) this.end(e);
      // The transport would open the standing stream again for ever, also after it was closed.
      if (standing && this.failure) return new Promise<never>(() => {});
      throw e;
    } finally {
      answered();
    }
  }
}

/** The error as the centre sent it: McpError puts its code before the message, and the agent's client does so again. */
function asSent(e: McpError): Error {
  const prefix = `MCP error ${e.code}: `;
  const message = e.message.startsWith(prefix) ? e.message.slice(prefix.length) : e.message;
  return Object.assign(new Error(message), { code: e.code, data: e.data });
}

function refusal(status: number, body: string): string {
  try {
    return RpcFailure.parse(JSON.parse(body)).error.message;
  } catch {
    const text = body.replace(/\s+/g, " ").trim().slice(0, MAX_REFUSAL_LENGTH);
    return `The centre answered with HTTP ${status}${text ? `: ${text}` : ""}`;
  }
}

/** Keeps one connection to the centre open: connects again whenever it is lost. */
export class CentreLink {
  /** Why there is no connection. */
  problem: Error = new Error("Connecting has only just begun.");
  private connection: Connection | undefined;
  private agent: AgentInfo | undefined;
  private readonly work = new Work();
  private stopped = false;
  private readonly waiting = new Set<(c: Connection | undefined) => void>();
  private pause: number;
  private wake: () => void = () => {};
  private lastLogged = "";

  constructor(private readonly o: LinkOptions) {
    this.pause = o.timing.retryMin;
  }

  get connected(): boolean {
    return this.connection !== undefined;
  }

  /** Begins to connect, in the name of the agent's client. */
  start(agent: AgentInfo): void {
    if (this.agent) return;
    this.agent = agent;
    void this.keepConnected(agent);
  }

  /** The connection, as soon as there is one; undefined after `ms`, or earlier when waiting is no use. */
  ready(ms: number): Promise<Connection | undefined> {
    if (this.connection) return Promise.resolve(this.connection);
    this.pause = this.o.timing.retryMin;
    this.wake();
    return new Promise((resolve) => {
      const done = (c: Connection | undefined) => {
        clearTimeout(timer);
        this.waiting.delete(done);
        resolve(c);
      };
      const timer = setTimeout(() => done(undefined), ms);
      this.waiting.add(done);
    });
  }

  /**
   * One request to the centre, sent a second time only when the first did not run. Rejects with NotRunError when
   * there is no connection.
   */
  async request(method: string, params: Record<string, unknown> | undefined, opts: RequestOptions): Promise<Record<string, unknown>> {
    for (let attempt = 1; ; attempt++) {
      const connection = await this.ready(this.o.timing.call);
      opts.signal.throwIfAborted();
      if (!connection) throw new NotRunError(this.problem.message);
      try {
        return await connection.request(method, params, opts);
      } catch (e) {
        if (!(e instanceof NotRunError) || attempt === 2) throw e;
      }
    }
  }

  async rootsChanged(): Promise<void> {
    await this.connection?.rootsChanged().catch(() => {});
  }

  /** Stops this machine's commands and says goodbye to the centre; takes less than 2 s. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.wake();
    await Promise.all([this.connection?.leave(), this.work.stop(STOPPED_WITHIN_MS)]);
  }

  private settle(c: Connection | undefined): void {
    for (const done of [...this.waiting]) done(c);
  }

  private async keepConnected(agent: AgentInfo): Promise<void> {
    const { config, timing, log, onConnect } = this.o;
    while (!this.stopped) {
      const connection: Connection = new Connection(this.o, agent, this.work, (why) => {
        this.problem = why;
        if (this.connection === connection) this.connection = undefined;
      });
      try {
        const snapshot = await connection.open();
        if (this.stopped) return await connection.leave();
        if (connection.failure) throw connection.failure;
        const since = Date.now();
        this.connection = connection;
        log(`connected to ${config.url}`);
        onConnect(snapshot);
        this.settle(connection);
        const why = await connection.over;
        if (this.stopped) return;
        log(`lost the connection to ${config.url}: ${why.message}`);
        // At once, unless the centre drops every connection as soon as it is made.
        if (Date.now() - since >= timing.retryMin) {
          this.pause = timing.retryMin;
          continue;
        }
      } catch (e) {
        const last = this.lastLogged;
        this.lastLogged = this.problem.message;
        if (last !== this.lastLogged) log(`cannot connect to ${config.url}: ${this.problem.message}`);
        if (e instanceof RefusedError && e.final) this.settle(undefined);
      }
      await this.sleep();
    }
  }

  private async sleep(): Promise<void> {
    if (this.stopped) return;
    const ms = this.pause;
    this.pause = Math.min(ms * 2, this.o.timing.retryMax);
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve) => {
      this.wake = resolve;
      timer = setTimeout(resolve, ms);
    });
    clearTimeout(timer);
    this.wake = () => {};
  }
}
