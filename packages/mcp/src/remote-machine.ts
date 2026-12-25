import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { EmptyResultSchema, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { MACHINE_METHOD, createRemoteMachine, machineDisconnected, type Machine } from "@harness/core/machine";
import { z } from "zod";

const PING_TIMEOUT_MS = 1000;
const READY_WITHIN_MS = 15_000;
const PING_PAUSE_MS = 100;

const Answer = z.object({}).passthrough();

export interface RemoteMachineLink {
  machine: Machine;
  /** The client's stream for requests from the centre ended: find out again when it listens. */
  streamLost(): void;
}

/** The machine of a connected plug: its operations go over the MCP session of `server`. */
export function linkRemoteMachine(o: {
  id: string;
  name: string;
  maxParallelRuns: number;
  /** Read when an operation runs: the server is made with the machine. */
  server: () => McpServer;
  closed: AbortSignal;
}): RemoteMachineLink {
  let listening: Promise<void> | undefined;

  /**
   * A request sent before the client's stream is open is lost without an error, so ping until one is answered.
   * Operations that come meanwhile share the wait.
   */
  function ready(): Promise<void> {
    if (!listening) {
      const wait = untilAnswered();
      listening = wait;
      wait.catch(() => {
        if (listening === wait) listening = undefined;
      });
    }
    return listening;
  }

  async function untilAnswered(): Promise<void> {
    const deadline = Date.now() + READY_WITHIN_MS;
    while (Date.now() < deadline && !o.closed.aborted) {
      try {
        await o.server().server.request({ method: "ping" }, EmptyResultSchema, { timeout: PING_TIMEOUT_MS });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, PING_PAUSE_MS));
      }
    }
    throw machineDisconnected(o.name, `The machine did not answer within ${READY_WITHIN_MS / 1000} s of the first request to it.`);
  }

  const machine = createRemoteMachine({
    id: o.id,
    name: o.name,
    maxParallelRuns: o.maxParallelRuns,
    closed: o.closed,
    async request(params, { timeout, signal }) {
      await ready();
      signal?.throwIfAborted();
      try {
        return await o.server().server.request(
          { method: MACHINE_METHOD, params: params as Record<string, unknown> },
          Answer,
          { timeout, signal },
        );
      } catch (e) {
        if (e instanceof McpError && e.code === ErrorCode.RequestTimeout) {
          throw machineDisconnected(o.name, `The machine did not answer within ${timeout / 1000} s.`);
        }
        throw e;
      }
    },
  });
  return {
    machine,
    streamLost: () => {
      listening = undefined;
    },
  };
}
