import http from "node:http";
import https from "node:https";

/** The connection was never made, so the centre did not see the request. `code` is the system's, e.g. ECONNREFUSED. */
export class NotSentError extends Error {
  override name = "NotSentError";
  constructor(readonly code: string | undefined, cause: unknown) {
    super(code === "ECONNREFUSED" ? "Nothing answers at that address (ECONNREFUSED)." : `No connection to that address (${code ?? String(cause)}).`, {
      cause,
    });
  }
}

export interface FetchHooks {
  /** The connection is made: from here on the centre may have the request. */
  onSent?(): void;
  /** The answer's body ended, properly or not. */
  onEnd?(): void;
}

/**
 * `fetch` on node:http, because Node's own gives up on an answer that is silent for 5 minutes, and a tool may
 * run longer. Each request has a connection of its own: a kept one may turn out closed only after the request
 * was written to it, and then nobody knows whether the centre got it.
 */
export function httpFetch(url: string | URL, init: RequestInit = {}, hooks: FetchHooks = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const secure = new URL(url).protocol === "https:";
    let sent = false;
    const req = (secure ? https : http).request(url, {
      method: init.method ?? "GET",
      headers: Object.fromEntries(new Headers(init.headers)),
      agent: false,
      signal: init.signal ?? undefined,
    });
    req.once("socket", (socket) =>
      socket.once(secure ? "secureConnect" : "connect", () => {
        sent = true;
        hooks.onSent?.();
      }),
    );
    // Stays for the whole request: an abort after the answer began is reported here too.
    req.on("error", (e: NodeJS.ErrnoException) => reject(sent ? e : new NotSentError(e.code, e)));
    req.once("response", (res) => {
      const status = res.statusCode ?? 0;
      const headers = new Headers();
      for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
      const body = bodyOf(res, hooks.onEnd);
      const empty = [204, 205, 304].includes(status);
      if (empty) void body.cancel();
      resolve(new Response(empty ? null : body, { status, statusText: res.statusMessage, headers }));
    });
    req.end(init.body as string | undefined);
  });
}

function bodyOf(res: http.IncomingMessage, onEnd?: () => void): ReadableStream<Uint8Array> {
  let over = false;
  const once = (then: () => void) => {
    if (over) return;
    over = true;
    then();
    onEnd?.();
  };
  return new ReadableStream<Uint8Array>({
    start(c) {
      res.on("data", (d: Buffer) => {
        if (over) return;
        c.enqueue(new Uint8Array(d));
        if ((c.desiredSize ?? 0) <= 0) res.pause();
      });
      res.on("end", () => once(() => c.close()));
      res.on("error", (e) => once(() => c.error(e)));
      res.on("close", () => once(() => c.error(new Error("the connection closed"))));
    },
    pull() {
      res.resume();
    },
    cancel() {
      once(() => res.destroy());
    },
  });
}
