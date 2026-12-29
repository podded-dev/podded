// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { type CatalogTool, TOOL_CATALOG } from "@/lib/tool-catalog";

import { ToolPicker } from "./tool-picker";

afterEach(cleanup);

const tool = (alias: string) => TOOL_CATALOG.find((t) => t.alias === alias)!;
const previousCodex: CatalogTool = {
  ...tool("codex"),
  alias: "codex-previous",
  previousOf: "codex",
  version: "0.1.0",
  sizeMb: 123,
};

function Harness({ initial, onTools }: { initial: string[]; onTools: (tools: string[]) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <ToolPicker
      tools={[tool("codex"), previousCodex, tool("node")]}
      value={value}
      onChange={(next) => {
        setValue(next);
        onTools(next);
      }}
    />
  );
}

const card = (name: RegExp) => screen.getByRole("checkbox", { name }).closest("li")!;

describe("ToolPicker", () => {
  it("shows one card per tool of the catalog, not one per version", () => {
    render(<ToolPicker tools={TOOL_CATALOG} value={[]} onChange={() => {}} />);
    const names = new Set(TOOL_CATALOG.map((t) => t.name));
    expect(screen.getAllByRole("checkbox")).toHaveLength(names.size);
    expect(screen.getAllByRole("checkbox", { name: /^Claude Code / })).toHaveLength(1);
  });

  it("opens a role on a previous version with the tool ticked, and that version's number and size", () => {
    render(<Harness initial={["codex-previous"]} onTools={() => {}} />);
    expect(screen.getByRole("checkbox", { name: /^Codex 0\.1\.0/ })).toHaveProperty(
      "checked",
      true,
    );
    expect(card(/^Codex /).textContent).toContain("123 MB");
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("1 selected, 123 MB in each pod.")).toBeTruthy();
  });

  it("switches a ticked tool to its previous version and back, and unticks whichever is in use", () => {
    let latest: string[] = [];
    render(<Harness initial={["codex", "node"]} onTools={(tools) => (latest = tools)} />);
    const previous = () =>
      screen.getByRole("switch", { name: "Use the previous version of Codex (0.1.0)" });

    expect(previous().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(previous());
    expect(latest).toEqual(["node", "codex-previous"]);
    expect(previous().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(previous());
    expect(latest).toEqual(["node", "codex"]);

    fireEvent.click(previous());
    fireEvent.click(screen.getByRole("checkbox", { name: /^Codex / }));
    expect(latest).toEqual(["node"]);
  });

  it("explains the switch, and puts it right after its tool's checkbox", () => {
    render(<Harness initial={["codex", "node"]} onTools={() => {}} />);
    const previous = screen.getByRole("switch");
    const described = document.getElementById(previous.getAttribute("aria-describedby")!)!;
    expect(described.textContent).toMatch(/step back .* update breaks something/);
    expect(previous.tabIndex).toBe(0);
    const order = [...screen.getAllByRole("checkbox"), previous].sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
    expect(order.indexOf(previous)).toBe(1);
  });

  it("shows no switch for a tool without a previous version, nor for one that is not ticked", () => {
    render(<Harness initial={["node"]} onTools={() => {}} />);
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /^Codex / }));
    expect(screen.getAllByRole("switch")).toHaveLength(1);
  });

  it("keeps a tool the catalog no longer has listed until it is unticked", () => {
    let latest: string[] | undefined;
    render(<Harness initial={["gone", "node"]} onTools={(tools) => (latest = tools)} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /^gone ?Not in the tool catalog/ }));
    expect(latest).toEqual(["node"]);
    expect(screen.queryByText("gone")).toBeNull();
  });
});
