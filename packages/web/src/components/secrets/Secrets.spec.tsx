import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SecretView } from "@/lib/api";
import { Secrets, type SecretActions } from "./Secrets";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const VALUE = "made-up-token-0001";

function secret(over: Partial<SecretView> & Pick<SecretView, "name">): SecretView {
  return {
    description: "",
    readable: true,
    lastUsedAt: null,
    lastUsedIn: null,
    createdAt: "2026-12-20T12:00:00.000Z",
    updatedAt: "2026-12-20T12:00:00.000Z",
    ...over,
  };
}

const JIRA = secret({
  name: "JIRA_TOKEN",
  description: "Jira, read and log work",
  lastUsedAt: "2026-12-23T11:50:00.000Z",
  lastUsedIn: "meyfi-service",
});
const GITLAB = secret({ name: "GITLAB_TOKEN", description: "GitLab, create MRs" });

function actions(over: Partial<SecretActions> = {}): SecretActions {
  return {
    addSecret: vi.fn().mockResolvedValue({ ok: true, data: null }),
    updateSecret: vi.fn().mockResolvedValue({ ok: true, data: null }),
    removeSecret: vi.fn().mockResolvedValue({ ok: true, data: null }),
    ...over,
  };
}

const row = (name: string) => screen.getByText(name).closest("tr")!;
const click = (name: string, within_: HTMLElement = document.body) =>
  fireEvent.click(within(within_).getByRole("button", { name }));
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement | HTMLTextAreaElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });

function openAdd() {
  click("Add secret");
  type("Name", "JIRA_TOKEN");
  type("Description", "Jira");
  type("Value", VALUE);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Secrets", () => {
  it("shows name, description and last use", () => {
    render(<Secrets secrets={[GITLAB, JIRA]} now={NOW} actions={actions()} />);
    expect(row("JIRA_TOKEN")).toHaveTextContent("Jira, read and log work");
    expect(row("JIRA_TOKEN")).toHaveTextContent("10m ago · meyfi-service");
    expect(row("GITLAB_TOKEN")).toHaveTextContent("GitLab, create MRs");
    expect(row("GITLAB_TOKEN")).toHaveTextContent("never");
    expect(screen.queryByText("Enter again")).toBeNull();
  });

  it("marks a secret that can no longer be read", () => {
    render(<Secrets secrets={[GITLAB, { ...JIRA, readable: false }]} now={NOW} actions={actions()} />);
    expect(within(row("JIRA_TOKEN")).getByText("Enter again")).toBeInTheDocument();
    expect(within(row("GITLAB_TOKEN")).queryByText("Enter again")).toBeNull();
  });

  it("adds a secret, then clears the form", async () => {
    const acts = actions();
    render(<Secrets secrets={[]} now={NOW} actions={acts} />);
    click("Add secret");
    type("Name", "jira_token");
    expect(field("Name")).toHaveValue("JIRA_TOKEN");
    type("Description", "Jira");
    expect(field("Value")).toHaveAttribute("autocomplete", "off");
    expect(field("Value").tagName).toBe("TEXTAREA");
    type("Value", "line 1\nline 2");
    click("Save");

    await waitFor(() => expect(screen.queryByLabelText("Value")).toBeNull());
    expect(acts.addSecret).toHaveBeenCalledWith({ name: "JIRA_TOKEN", description: "Jira", value: "line 1\nline 2" });
    click("Add secret");
    expect(field("Name")).toHaveValue("");
    expect(field("Value")).toHaveValue("");
  });

  it("warns that a short value is not masked", () => {
    render(<Secrets secrets={[]} now={NOW} actions={actions()} />);
    click("Add secret");
    type("Value", " 1234567 ");
    expect(screen.getByText(/Values under 8 characters are not hidden/)).toBeInTheDocument();
    type("Value", "12345678");
    expect(screen.queryByText(/Values under 8 characters/)).toBeNull();
  });

  it("edits without asking for the value again", async () => {
    const acts = actions();
    render(<Secrets secrets={[JIRA]} now={NOW} actions={acts} />);
    click("Edit JIRA_TOKEN");
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(field("Description")).toHaveValue("Jira, read and log work");
    expect(field("Value")).toHaveValue("");
    expect(screen.getByText("Leave empty to keep the current value")).toBeInTheDocument();

    type("Description", "Jira, read only");
    click("Save");
    await waitFor(() => expect(screen.queryByLabelText("Value")).toBeNull());
    expect(acts.updateSecret).toHaveBeenCalledWith("JIRA_TOKEN", { description: "Jira, read only" });
  });

  it("replaces the value when one is typed", async () => {
    const acts = actions();
    render(<Secrets secrets={[JIRA]} now={NOW} actions={acts} />);
    click("Edit JIRA_TOKEN");
    type("Value", VALUE);
    click("Save");
    await waitFor(() => expect(screen.queryByLabelText("Value")).toBeNull());
    expect(acts.updateSecret).toHaveBeenCalledWith("JIRA_TOKEN", { description: JIRA.description, value: VALUE });
  });

  it.each([
    ["answers with an error", async () => ({ ok: false as const, error: "already exists" }), "already exists"],
    ["cannot be reached", () => Promise.reject(new Error(`lost ${VALUE}`)), "Request failed"],
  ])("keeps the input when the save %s", async (_case, addSecret, message) => {
    render(<Secrets secrets={[]} now={NOW} actions={actions({ addSecret })} />);
    openAdd();
    click("Save");
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("alert")).not.toHaveTextContent(VALUE);
    expect(field("Name")).toHaveValue("JIRA_TOKEN");
    expect(field("Description")).toHaveValue("Jira");
    expect(field("Value")).toHaveValue(VALUE);
  });

  it("keeps an open form's input when the page refreshes, even while the API is down", () => {
    const acts = actions();
    const { rerender } = render(<Secrets secrets={[JIRA]} now={NOW} actions={acts} />);
    click("Edit JIRA_TOKEN");
    type("Description", "typing…");
    type("Value", VALUE);
    const input = field("Value");
    for (const secrets of [[GITLAB, { ...JIRA, description: "changed elsewhere" }], null, []]) {
      rerender(<Secrets secrets={secrets} now={NOW + 3000} actions={{ ...acts }} />);
      expect(field("Value")).toBe(input);
      expect(input).toHaveValue(VALUE);
      expect(field("Description")).toHaveValue("typing…");
    }
  });

  it("forgets the input on Cancel and when another secret is edited", () => {
    render(<Secrets secrets={[GITLAB, JIRA]} now={NOW} actions={actions()} />);
    click("Edit JIRA_TOKEN");
    type("Value", VALUE);
    click("Edit GITLAB_TOKEN");
    expect(field("Value")).toHaveValue("");
    expect(field("Description")).toHaveValue("GitLab, create MRs");
    click("Cancel");
    expect(screen.queryByLabelText("Value")).toBeNull();
  });

  it("asks before deleting and names the secret", async () => {
    const acts = actions();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Secrets secrets={[JIRA]} now={NOW} actions={acts} />);
    click("Delete JIRA_TOKEN");
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("JIRA_TOKEN"));
    expect(acts.removeSecret).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    click("Delete JIRA_TOKEN");
    await waitFor(() => expect(acts.removeSecret).toHaveBeenCalledWith("JIRA_TOKEN"));
  });

  it("shows why a delete failed", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const removeSecret = vi.fn().mockResolvedValue({ ok: false, error: "boom" });
    render(<Secrets secrets={[JIRA]} now={NOW} actions={actions({ removeSecret })} />);
    click("Delete JIRA_TOKEN");
    expect(await screen.findByRole("alert")).toHaveTextContent("boom");
  });
});
