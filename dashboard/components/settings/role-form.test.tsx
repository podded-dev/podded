// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import type { Role } from "@/lib/contracts";

import { RoleForm } from "./role-form";

afterEach(cleanup);

const role: Role = { alias: "backend", repos: [], tools: [], egressHosts: [], mounts: [] };

function Harness({
  models,
  initial = role,
  invalid,
  machineMemoryMi,
  onRole,
}: {
  models?: string[];
  initial?: Role;
  invalid?: PropertyKey[][];
  machineMemoryMi?: number | null;
  onRole: (role: Role) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <RoleForm
      tools={[]}
      gatewayModels={models}
      value={value}
      invalid={invalid}
      machineMemoryMi={machineMemoryMi}
      onChange={(next) => {
        setValue(next);
        onRole(next);
      }}
    />
  );
}

const openTab = (name: string | RegExp) => fireEvent.click(screen.getByRole("tab", { name }));
const selectedTab = () => screen.getByRole("tab", { selected: true }).textContent;

describe("RoleForm tabs", () => {
  it("groups the fields in four tabs, and opens on General", () => {
    render(<Harness onRole={() => {}} />);
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "General",
      "Code",
      "Network",
      "AI",
    ]);
    expect(selectedTab()).toBe("General");
    expect(screen.getByRole("textbox", { name: "Name" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add repository" })).toBeNull();
    openTab("Code");
    expect(screen.getByRole("button", { name: "Add repository" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
  });

  it("keeps what was typed in a tab while another is open", () => {
    render(<Harness onRole={() => {}} />);
    openTab("Network");
    fireEvent.change(screen.getByLabelText("Allowed hosts"), {
      target: { value: "api.anthropic.com\n\n" },
    });
    openTab("General");
    openTab("Network");
    expect(screen.getByLabelText("Allowed hosts")).toHaveProperty("value", "api.anthropic.com\n\n");
  });

  it("marks the tabs with a problem, and opens the first one when a check finds some", () => {
    const { rerender } = render(<Harness onRole={() => {}} />);
    openTab("AI");
    rerender(
      <Harness
        invalid={[
          ["egressHosts", 0],
          ["mounts", 0, "path"],
        ]}
        onRole={() => {}}
      />,
    );
    expect(selectedTab()).toMatch(/^Code/);
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "General",
      "Code, has a problem to fix",
      "Network, has a problem to fix",
      "AI",
    ]);
  });

  it("stays on the open tab when it has a problem of its own, and while the problems are the same", () => {
    const { rerender } = render(<Harness onRole={() => {}} />);
    openTab("Network");
    rerender(
      <Harness
        invalid={[
          ["repos", 0],
          ["egressHosts", 0],
        ]}
        onRole={() => {}}
      />,
    );
    expect(selectedTab()).toMatch(/^Network/);
    openTab("General");
    rerender(
      <Harness
        invalid={[
          ["repos", 0],
          ["egressHosts", 0],
        ]}
        onRole={() => {}}
      />,
    );
    expect(selectedTab()).toBe("General");
  });
});

describe("RoleForm model limits", () => {
  it("shows no limits when the installation has no gateway", () => {
    render(<Harness onRole={() => {}} />);
    expect(screen.queryByText("Model limits")).toBeNull();
  });

  it("allows the ticked models only, and every model when none is ticked", () => {
    let latest = role;
    render(<Harness models={["qwen3-coder", "llama-70b"]} onRole={(next) => (latest = next)} />);
    fireEvent.click(screen.getByLabelText("llama-70b"));
    expect(latest.allowedModels).toEqual(["llama-70b"]);
    fireEvent.click(screen.getByLabelText("llama-70b"));
    expect(latest.allowedModels).toEqual([]);
  });

  it("sets a spend limit with a period, and clears it when emptied", () => {
    let latest = role;
    render(<Harness models={["qwen3-coder"]} onRole={(next) => (latest = next)} />);
    fireEvent.change(screen.getByLabelText("Spend limit per pod, in US dollars"), {
      target: { value: "25.5" },
    });
    expect(latest.budget).toEqual({ usd: 25.5, period: "month" });
    fireEvent.change(screen.getByLabelText("Spend limit period"), { target: { value: "day" } });
    expect(latest.budget).toEqual({ usd: 25.5, period: "day" });
    fireEvent.change(screen.getByLabelText("Spend limit per pod, in US dollars"), {
      target: { value: "" },
    });
    expect(latest.budget).toBeUndefined();
  });

  it("says these are limits the company sets for its developers", () => {
    render(<Harness models={["qwen3-coder"]} onRole={() => {}} />);
    expect(screen.getByText(/Limits your company sets for the developers/)).toBeTruthy();
  });
});

describe("RoleForm memory limit", () => {
  const slider = () =>
    screen.getByRole("slider", { name: "Memory limit per pod" }) as HTMLInputElement;

  it("offers 1Gi to 64Gi in whole Gi, at the default when the role sets none", () => {
    render(<Harness onRole={() => {}} />);
    expect(slider().min).toBe("1");
    expect(slider().max).toBe("64");
    expect(slider().step).toBe("1");
    expect(slider().value).toBe("4");
    expect(screen.getByText("4Gi (default)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use the default" })).toBeNull();
  });

  it("writes the chosen value in Gi, and nothing back at the default", () => {
    let latest = role;
    render(<Harness onRole={(next) => (latest = next)} />);
    fireEvent.change(slider(), { target: { value: "12" } });
    expect(latest.resources).toEqual({ memory: "12Gi" });
    expect(screen.getByText("12Gi")).toBeTruthy();
    fireEvent.change(slider(), { target: { value: "4" } });
    expect("resources" in latest).toBe(false);
    expect(screen.getByText("4Gi (default)")).toBeTruthy();
  });

  it("goes back to the default with the reset link", () => {
    let latest = role;
    render(
      <Harness
        initial={{ ...role, resources: { memory: "16Gi" } }}
        onRole={(next) => (latest = next)}
      />,
    );
    expect(slider().value).toBe("16");
    fireEvent.click(screen.getByRole("button", { name: "Use the default" }));
    expect("resources" in latest).toBe(false);
    expect(slider().value).toBe("4");
  });

  it("shows a value that is not a whole Gi as it is, and keeps it until moved", () => {
    let latest: Role | null = null;
    render(
      <Harness
        initial={{ ...role, resources: { memory: "1536Mi" } }}
        onRole={(next) => (latest = next)}
      />,
    );
    expect(screen.getByText("1536Mi")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "api" } });
    expect(latest!.resources).toEqual({ memory: "1536Mi" });
    fireEvent.change(slider(), { target: { value: "3" } });
    expect(latest!.resources).toEqual({ memory: "3Gi" });
  });

  it("marks the slider when the contract finds the memory limit wrong", () => {
    render(<Harness invalid={[["resources", "memory"]]} onRole={() => {}} />);
    expect(slider().getAttribute("aria-invalid")).toBe("true");
  });
});

describe("RoleForm memory limit and the machine", () => {
  const slider = () =>
    screen.getByRole("slider", { name: "Memory limit per pod" }) as HTMLInputElement;
  const warning = () => screen.queryByText(/more memory than this machine has/);

  it("warns when the limit is above the machine's memory, and still changes the role", () => {
    let latest = role;
    // A 16 GiB machine reports a little less than 16384 Mi in /proc/meminfo.
    render(<Harness machineMemoryMi={15_990} onRole={(next) => (latest = next)} />);
    expect(warning()).toBeNull();
    fireEvent.change(slider(), { target: { value: "16" } });
    expect(warning()).toBeTruthy();
    expect(latest.resources).toEqual({ memory: "16Gi" });
    expect(slider().getAttribute("aria-invalid")).toBeNull();
    fireEvent.change(slider(), { target: { value: "15" } });
    expect(warning()).toBeNull();
  });

  it("warns about the default when the machine is smaller than it", () => {
    render(<Harness machineMemoryMi={2048} onRole={() => {}} />);
    expect(warning()).toBeTruthy();
  });

  it("marks the machine's memory on the slider", () => {
    render(<Harness machineMemoryMi={15_990} onRole={() => {}} />);
    expect(screen.getByText("This machine: 15.6Gi")).toBeTruthy();
  });

  it("shows no mark and no warning when the machine has not reported its hardware", () => {
    render(
      <Harness
        machineMemoryMi={null}
        initial={{ ...role, resources: { memory: "64Gi" } }}
        onRole={() => {}}
      />,
    );
    expect(screen.queryByText(/This machine:/)).toBeNull();
    expect(warning()).toBeNull();
  });
});

describe("RoleForm MCP servers (#347)", () => {
  it("names the catalog's MCP servers the role's pods use, and none until one is ticked", () => {
    let latest = role;
    render(<Harness onRole={(next) => (latest = next)} />);
    const linear = screen.getByLabelText(/^Linear/);
    expect(linear).toHaveProperty("checked", false);
    fireEvent.click(linear);
    expect(latest.mcpServers).toEqual(["linear"]);
    fireEvent.click(screen.getByLabelText(/^Linear/));
    expect(latest.mcpServers).toEqual([]);
  });

  it("says each developer gives their own key, never one for the role", () => {
    render(<Harness onRole={() => {}} />);
    expect(document.body.textContent).toMatch(/each developer.*own key/i);
    expect(screen.queryByLabelText(/token|api key/i)).toBeNull();
  });

  it("keeps a server this release's catalog does not have listed, so it can be unticked", () => {
    let latest: Role = { ...role, mcpServers: ["linear", "jira"] };
    render(<Harness initial={latest} onRole={(next) => (latest = next)} />);
    expect(screen.getByLabelText(/^Linear/)).toHaveProperty("checked", true);
    fireEvent.click(screen.getByLabelText(/^jira/));
    expect(latest.mcpServers).toEqual(["linear"]);
  });
});

describe("RoleForm MCP tools (#348)", () => {
  const linear = (rule?: NonNullable<Role["mcpTools"]>[string]): Role => ({
    ...role,
    mcpServers: ["linear"],
    ...(rule ? { mcpTools: { linear: rule } } : {}),
  });

  it("gives a ticked server the suggested settings, and takes them away when it is unticked", () => {
    let latest = role;
    render(<Harness onRole={(next) => (latest = next)} />);
    expect(screen.queryByText("Linear tools")).toBeNull();
    fireEvent.click(screen.getByLabelText(/^Linear/));
    // Reads allowed, and a tool Linear adds later blocked until someone allows it.
    expect(latest.mcpTools?.linear.default).toBe("block");
    expect(latest.mcpTools?.linear.except).toContain("ListIssues");
    expect(screen.getByLabelText("Tool ListIssues of Linear")).toHaveProperty("value", "allow");
    expect(screen.getByLabelText("Every other tool of Linear")).toHaveProperty("value", "block");
    fireEvent.click(screen.getByLabelText(/^Linear/));
    expect("mcpTools" in latest).toBe(false);
    expect(screen.queryByText("Linear tools")).toBeNull();
  });

  it("blocks and allows one tool, leaving the others", () => {
    let latest = linear({ default: "block", except: ["ListIssues", "RetrieveEntities"] });
    render(<Harness initial={latest} onRole={(next) => (latest = next)} />);
    fireEvent.change(screen.getByLabelText("Tool ListIssues of Linear"), {
      target: { value: "block" },
    });
    expect(latest.mcpTools).toEqual({ linear: { default: "block", except: ["RetrieveEntities"] } });
    fireEvent.change(screen.getByLabelText("Tool CreateIssue of Linear"), {
      target: { value: "allow" },
    });
    expect(latest.mcpTools).toEqual({
      linear: { default: "block", except: ["RetrieveEntities", "CreateIssue"] },
    });
  });

  it("changes what every other tool gets without changing the listed ones", () => {
    let latest = linear({ default: "block", except: ["ListIssues"] });
    render(<Harness initial={latest} onRole={(next) => (latest = next)} />);
    fireEvent.change(screen.getByLabelText("Every other tool of Linear"), {
      target: { value: "allow" },
    });
    expect(latest.mcpTools?.linear.default).toBe("allow");
    expect(latest.mcpTools?.linear.except).not.toContain("ListIssues");
    expect(latest.mcpTools?.linear.except).toContain("RetrieveEntities");
    expect(screen.getByLabelText("Tool ListIssues of Linear")).toHaveProperty("value", "allow");
    expect(screen.getByLabelText("Tool RetrieveEntities of Linear")).toHaveProperty(
      "value",
      "block",
    );
  });

  it("names a tool the catalog does not know, which gets the opposite of the others", () => {
    let latest = linear({ default: "allow", except: [] });
    render(<Harness initial={latest} onRole={(next) => (latest = next)} />);
    fireEvent.change(screen.getByLabelText("A tool of Linear to block, by name"), {
      target: { value: " archive_team " },
    });
    openTab("AI");
    fireEvent.click(screen.getByRole("button", { name: "Block this tool" }));
    expect(latest.mcpTools).toEqual({ linear: { default: "allow", except: ["archive_team"] } });
    expect(screen.getByLabelText("Tool archive_team of Linear")).toHaveProperty("value", "block");
  });

  it("says every tool is allowed for a server saved without a rule, and offers the suggestion", () => {
    let latest = linear();
    render(<Harness initial={latest} onRole={(next) => (latest = next)} />);
    expect(document.body.textContent).toMatch(/No rule yet: every tool is allowed/);
    expect(screen.getByLabelText("Tool ListIssues of Linear")).toHaveProperty("value", "allow");
    openTab("AI");
    fireEvent.click(screen.getByRole("button", { name: "Use the suggested settings" }));
    expect(latest.mcpTools?.linear.default).toBe("block");
    expect(document.body.textContent).not.toMatch(/No rule yet/);
  });

  it("says the rules only narrow what the developer's own key allows", () => {
    render(<Harness initial={linear()} onRole={() => {}} />);
    expect(document.body.textContent).toMatch(/only narrows .* own key allows, never widens/);
  });
});

describe("RoleForm errors under their field", () => {
  it("shows each sentence under its field and ties the field to it", () => {
    render(
      <RoleForm
        tools={[]}
        value={{
          ...role,
          alias: "Back End",
          repos: [
            { url: "https://github.com/acme/api.git", access: "read" },
            { url: "ftp://nope", access: "read" },
          ],
        }}
        errors={[
          { path: ["alias"], text: "Name: use lowercase letters, digits and hyphens." },
          { path: ["repos", 1, "url"], text: "Repository 2: use an https address." },
        ]}
        onChange={() => {}}
      />,
    );
    const name = screen.getByRole("textbox", { name: "Name" });
    expect(name.getAttribute("aria-invalid")).toBe("true");
    const nameError = document.getElementById(name.getAttribute("aria-describedby")!);
    expect(nameError?.textContent).toBe("Name: use lowercase letters, digits and hyphens.");

    // The Code tab is marked, and the sentence sits with the second repository, not the first.
    expect(screen.getByRole("tab", { name: /Code, has a problem to fix/ })).toBeTruthy();
    openTab(/Code/);
    const first = screen.getByRole("textbox", { name: "Repository 1 address" });
    const second = screen.getByRole("textbox", { name: "Repository 2 address" });
    expect(first.getAttribute("aria-describedby")).toBeNull();
    expect(first.getAttribute("aria-invalid")).toBeNull();
    expect(second.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(second.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Repository 2: use an https address.",
    );
  });

  it("keeps the hint of the hosts box when it adds an error to it", () => {
    render(
      <RoleForm
        tools={[]}
        value={{ ...role, egressHosts: ["not a host"] }}
        errors={[{ path: ["egressHosts", 0], text: "Allowed host 1: this is not a hostname." }]}
        onChange={() => {}}
      />,
    );
    const hosts = screen.getByRole("textbox", { name: "Allowed hosts" });
    const described = hosts.getAttribute("aria-describedby")!.split(" ");
    expect(described).toHaveLength(2);
    expect(described.map((id) => document.getElementById(id)?.textContent).join(" | ")).toMatch(
      /One hostname per line.* \| Allowed host 1: this is not a hostname\./,
    );
  });

  it("shows nothing extra without errors", () => {
    render(<Harness onRole={() => {}} />);
    expect(
      screen.getByRole("textbox", { name: "Name" }).getAttribute("aria-describedby"),
    ).toBeNull();
  });
});
