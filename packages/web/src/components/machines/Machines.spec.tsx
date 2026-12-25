import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MachineConnection, MachineView } from "@/lib/api";
import { Machines, type MachineActions } from "./Machines";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const KEY = "hm_made-up-key-0001";
const CENTRE = "http://127.0.0.1:4000";

function connection(over: Partial<MachineConnection> & Pick<MachineConnection, "id">): MachineConnection {
  return {
    client: { name: "claude-code", version: "2.1.0" },
    connectedAt: "2026-12-24T11:00:00.000Z",
    lastSeenAt: "2026-12-24T11:59:48.000Z",
    worktrees: [],
    ...over,
  };
}

function machine(over: Partial<MachineView> & Pick<MachineView, "id" | "name">): MachineView {
  return {
    hasKey: true,
    createdAt: "2026-12-20T12:00:00.000Z",
    lastSeenAt: null,
    revokedAt: null,
    connected: (over.connections?.length ?? 0) > 0,
    connections: [],
    holding: [],
    ...over,
  };
}

const LOCAL = machine({ id: "local", name: "desk", hasKey: false });
const LAPTOP = machine({
  id: "m2",
  name: "laptop",
  lastSeenAt: "2026-12-24T11:55:00.000Z",
  holding: [
    { repo: "alpha", key: "login", state: "active" },
    { repo: "alpha", key: "signup", state: "passing" },
    { repo: "beta", key: "export", state: "blocked" },
  ],
});
const OLD = machine({ id: "m1", name: "old-pc", hasKey: false, revokedAt: "2026-12-22T12:00:00.000Z" });

function actions(over: Partial<MachineActions> = {}): MachineActions {
  return {
    addMachine: vi.fn().mockResolvedValue({ ok: true, data: { name: "laptop", key: KEY } }),
    replaceKey: vi.fn().mockResolvedValue({ ok: true, data: { name: "laptop", key: KEY } }),
    revokeMachine: vi.fn().mockResolvedValue({ ok: true, data: null }),
    ...over,
  };
}

function show(machines: MachineView[] | null, acts = actions()) {
  const view = (m: MachineView[] | null, now = NOW) => (
    <Machines machines={m} now={now} centreUrl={CENTRE} actions={{ ...acts }} />
  );
  const { rerender, container } = render(view(machines));
  return { acts, container, refresh: (m: MachineView[] | null) => rerender(view(m, NOW + 3000)) };
}

const row = (name: string) => screen.getByText(name).closest("tr")!;
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const dialog = () => screen.getByRole("dialog");
const connections = (name: string) =>
  within(screen.getByRole("list", { name: `Connections of ${name}` }))
    .getAllByRole("listitem")
    .map((li) => li.textContent);

async function addLaptop() {
  click("Add machine");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "laptop" } });
  click("Add");
  await screen.findByText("This key is shown only once.");
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
});

describe("the list", () => {
  it("shows whether a machine is connected, when it was last seen, its key and its tasks", () => {
    show([LOCAL, LAPTOP, machine({ id: "m3", name: "server", connections: [connection({ id: "c1" })] })]);
    expect(row("desk")).toHaveTextContent("Never connected");
    expect(row("desk")).toHaveTextContent("No key");
    expect(row("laptop")).toHaveTextContent("Seen 5m ago");
    expect(row("laptop")).toHaveTextContent("Issued");
    for (const task of ["alpha/login", "alpha/signup", "beta/export"]) expect(row("laptop")).toHaveTextContent(task);
    expect(within(row("server")).getByText("Connected")).toBeInTheDocument();
  });

  it("lists revoked machines last, without actions", () => {
    show([OLD, LOCAL, LAPTOP]);
    const names = screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0]!.textContent);
    expect(names).toEqual(["desk", "laptop", "old-pc"]);
    expect(row("old-pc")).toHaveTextContent("Revoked 2d ago");
    expect(within(row("old-pc")).queryByRole("button")).toBeNull();
    expect(within(row("laptop")).getAllByRole("button").map((b) => b.textContent)).toEqual(["New key", "Revoke"]);
  });

  it("lists each open connection: client, worktrees, last seen", () => {
    show([
      machine({
        id: "local",
        name: "desk",
        connections: [
          connection({ id: "c1", worktrees: [{ repoName: "harness-manager", worktreePath: "D:\\work\\harness-manager" }] }),
          connection({
            id: "c2",
            client: { name: "cursor-vscode", version: "1.0.0" },
            lastSeenAt: "2026-12-24T11:58:00.000Z",
            worktrees: [
              { repoName: "alpha", worktreePath: "/home/x/wt login" },
              { repoName: "beta", worktreePath: "/home/x/beta" },
            ],
          }),
          connection({ id: "c3", client: { name: "my-agent", version: "" } }),
          connection({ id: "c4", client: null }),
        ],
      }),
      LAPTOP,
    ]);
    expect(connections("desk")).toEqual([
      "Claude Code 2.1.0 · harness-manager · seen 12s ago",
      "Cursor 1.0.0 · alpha (wt login), beta · seen 2m ago",
      "my-agent · No repo open · seen 12s ago",
      "Unknown client · No repo open · seen 12s ago",
    ]);
    expect(screen.queryByRole("list", { name: "Connections of laptop" })).toBeNull();
  });

  it("shows a client's name as text, whatever it contains", () => {
    const { container } = show([
      machine({ id: "m2", name: "laptop", connections: [connection({ id: "c1", client: { name: "<img src=x>", version: "1" } })] }),
    ]);
    expect(container.querySelector("img")).toBeNull();
    expect(connections("laptop")[0]).toContain("<img src=x> 1");
  });
});

describe("a new key", () => {
  it("is shown once after a machine was added, with the configuration for both clients", async () => {
    const { acts } = show([LOCAL]);
    await addLaptop();
    expect(acts.addMachine).toHaveBeenCalledWith("laptop");
    expect(screen.queryByLabelText("Name")).toBeNull();

    const card = screen.getByRole("region", { name: "Key for laptop" });
    expect(within(card).getByText(KEY)).toBeInTheDocument();
    expect(card).toHaveTextContent("Claude Code");
    expect(card).toHaveTextContent("Cursor");
    const config = JSON.parse(card.querySelector("pre")!.textContent!) as unknown;
    expect(config).toEqual({
      mcpServers: {
        harness: {
          command: "harness-mcp",
          env: { HARNESS_KEY: KEY },
        },
      },
    });

    click("Done");
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it("names the centre's address only when harness-mcp would not find it by itself", async () => {
    const url = "http://127.0.0.1:4100";
    render(<Machines machines={[LOCAL]} now={NOW} centreUrl={url} actions={actions()} />);
    await addLaptop();
    const card = screen.getByRole("region", { name: "Key for laptop" });
    const config = JSON.parse(card.querySelector("pre")!.textContent!) as { mcpServers: { harness: { env: unknown } } };
    expect(config.mcpServers.harness.env).toEqual({ HARNESS_CENTRE_URL: url, HARNESS_KEY: KEY });
  });

  it("can be copied, and so can the configuration", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    show([LOCAL]);
    await addLaptop();
    click("Copy key");
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(KEY));
    click("Copy configuration");
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('"mcpServers"')));
    expect((await screen.findAllByText("Copied")).length).toBeGreaterThan(0);
  });

  it("stays through refreshes and an API outage, and nothing can replace it before Done", async () => {
    const { refresh } = show([LOCAL, LAPTOP]);
    await addLaptop();
    for (const machines of [[LOCAL], null, [LOCAL, LAPTOP]]) {
      refresh(machines);
      expect(screen.getByText(KEY)).toBeInTheDocument();
    }
    for (const name of ["Add machine", "New key for laptop", "Revoke laptop"]) expect(button(name)).toBeDisabled();
    click("Done");
    expect(button("Add machine")).toBeEnabled();
  });

  it("is kept out of the URL, cookies and browser storage", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const url = window.location.href;
    show([LOCAL]);
    await addLaptop();
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
    expect(window.location.href).toBe(url);
  });

  it("replaces the old one only after a warning", async () => {
    const { acts } = show([LAPTOP]);
    click("New key for laptop");
    expect(dialog()).toHaveTextContent("Clients connected with the old key stop until they get the new key.");
    click("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(acts.replaceKey).not.toHaveBeenCalled();

    click("New key for laptop");
    click("Create new key");
    expect(await screen.findByText(KEY)).toBeInTheDocument();
    expect(acts.replaceKey).toHaveBeenCalledWith("m2");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not warn about an old key when the machine has none", () => {
    show([LOCAL]);
    click("New key for desk");
    expect(dialog()).toHaveTextContent("This machine has no key yet.");
    expect(dialog()).not.toHaveTextContent("old key");
  });

  it("keeps the dialog open with the reason when it fails", async () => {
    show([LAPTOP], actions({ replaceKey: vi.fn().mockResolvedValue({ ok: false, error: "was revoked" }) }));
    click("New key for laptop");
    click("Create new key");
    expect(await within(dialog()).findByRole("alert")).toHaveTextContent("was revoked");
  });
});

describe("adding a machine", () => {
  it.each([
    ["is refused", async () => ({ ok: false as const, error: "already exists" }), "already exists"],
    ["cannot be sent", () => Promise.reject(new Error("lost")), "Request failed"],
  ])("keeps the typed name when it %s", async (_case, addMachine, message) => {
    const { refresh } = show([LOCAL], actions({ addMachine }));
    click("Add machine");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "laptop" } });
    click("Add");
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    refresh(null);
    expect(screen.getByLabelText("Name")).toHaveValue("laptop");
  });
});

describe("revoking a machine", () => {
  it("lists the tasks that go back to Not started, and only those", async () => {
    const { acts } = show([LOCAL, LAPTOP]);
    click("Revoke laptop");
    const tasks = within(dialog()).getAllByRole("listitem").map((li) => li.textContent);
    expect(tasks).toEqual(["alpha/login", "beta/export"]);
    expect(dialog()).toHaveTextContent("These tasks go back to Not started");
    expect(dialog()).not.toHaveTextContent("the centre runs on");
    expect(acts.revokeMachine).not.toHaveBeenCalled();
    click("Revoke");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(acts.revokeMachine).toHaveBeenCalledWith("m2");
  });

  it("follows the machine's tasks while open, and survives a refresh and an outage", () => {
    const { refresh } = show([LAPTOP]);
    click("Revoke laptop");
    const open = dialog();
    refresh([{ ...LAPTOP, holding: [{ repo: "alpha", key: "reset", state: "active" }] }]);
    expect(dialog()).toBe(open);
    expect(within(open).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["alpha/reset"]);
    refresh(null);
    expect(dialog()).toBe(open);
    refresh([{ ...LAPTOP, holding: [] }]);
    expect(open).toHaveTextContent("No task goes back to Not started.");
  });

  it("warns about the machine the centre runs on, and shows why the API refuses it", async () => {
    const error = "This machine cannot be revoked while clients without a key may connect";
    show([LOCAL, LAPTOP], actions({ revokeMachine: vi.fn().mockResolvedValue({ ok: false, error }) }));
    click("Revoke desk");
    expect(dialog()).toHaveTextContent("the centre runs on");
    expect(dialog()).toHaveTextContent("cannot be undone from the dashboard");
    expect(dialog()).toHaveTextContent("clients on it stop working");
    click("Revoke");
    expect(await within(dialog()).findByRole("alert")).toHaveTextContent(error);
  });

  it("closes on Escape, but not while the request runs", async () => {
    let finish = (_: { ok: true; data: null }) => {};
    const revokeMachine = vi.fn(() => new Promise<{ ok: true; data: null }>((r) => (finish = r)));
    show([LAPTOP], actions({ revokeMachine }));
    click("Revoke laptop");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    click("Revoke laptop");
    click("Revoke");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(dialog()).toBeInTheDocument();
    finish({ ok: true, data: null });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps Tab inside the dialog", () => {
    show([LAPTOP]);
    click("Revoke laptop");
    expect(dialog()).toHaveFocus();
    button("Revoke").focus();
    fireEvent.keyDown(button("Revoke"), { key: "Tab" });
    expect(button("Cancel")).toHaveFocus();
    fireEvent.keyDown(button("Cancel"), { key: "Tab", shiftKey: true });
    expect(button("Revoke")).toHaveFocus();
  });
});
