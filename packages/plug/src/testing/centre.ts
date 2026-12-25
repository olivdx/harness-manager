import net from "node:net";
import { createHarness, type Harness, type MachineView } from "@harness/core";
import type { TestDb } from "@harness/core/testing";
import { startServer, type StartedServer } from "@harness/server/testing";
import { assertTemporary } from "./isolation.js";

export interface TestCentre {
  /** The same after a restart. */
  readonly url: string;
  readonly harness: Harness;
  /** The machines as the dashboard's API lists them. */
  machines(): Promise<MachineView[]>;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** A real centre in this process, on a port of its own that it keeps when it starts again. */
export async function startCentre(db: TestDb): Promise<TestCentre> {
  let server: StartedServer | undefined;
  let harness!: Harness;
  let url = "";
  const start = async () => {
    assertTemporary(process.env.HARNESS_SKILLS_DIR); // of the centre's own machine
    harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
    server = await startServer({ harness, port: url === "" ? 0 : Number(new URL(url).port) });
    url = server.url;
  };
  await start();
  return {
    get url() {
      return url;
    },
    get harness() {
      return harness;
    },
    machines: async () => (await (await fetch(`${url}/machines`)).json()) as MachineView[],
    start,
    async stop() {
      await server?.close();
      server = undefined;
    },
  };
}

export interface Relay {
  readonly url: string;
  /** Everything the plug sent since the start. */
  sent(): string;
  /** While true, nothing from the centre reaches the plug, and the plug does not notice. */
  mute(on: boolean): void;
  /** Breaks the open connections that carry `text`, and nothing else. */
  breakThose(text: string): void;
  /** What a killed centre looks like from the plug: every connection breaks and new ones are refused. */
  die(): Promise<void>;
  live(): Promise<void>;
}

/** A TCP relay in front of the centre, so that a test can take the centre away without a proper goodbye. */
export async function relayTo(centreUrl: string): Promise<Relay> {
  const target = Number(new URL(centreUrl).port);
  const open = new Map<net.Socket, { sent: string; up: net.Socket }>();
  let sent = "";
  let muted = false;
  let port = 0;
  let server: net.Server;
  const live = async () => {
    server = net.createServer((down) => {
      const up = net.connect(target, "127.0.0.1");
      const link = { sent: "", up };
      open.set(down, link);
      down.on("data", (d) => {
        sent += d.toString("latin1");
        link.sent += d.toString("latin1");
        up.write(d);
      });
      up.on("data", (d) => {
        if (!muted) down.write(d);
      });
      const end = () => {
        open.delete(down);
        up.destroy();
        down.destroy();
      };
      for (const s of [up, down]) s.on("error", end).on("close", end);
    });
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    port = (server.address() as net.AddressInfo).port;
  };
  await live();
  return {
    get url() {
      return `http://127.0.0.1:${port}`;
    },
    sent: () => sent,
    mute: (on) => {
      muted = on;
    },
    breakThose(text) {
      for (const [down, link] of open) if (link.sent.includes(text)) down.destroy();
    },
    async die() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const down of open.keys()) down.destroy();
      await closed;
    },
    live,
  };
}
