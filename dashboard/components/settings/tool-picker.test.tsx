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

describe("ToolPicker", () => {
  it("offers a tool's previous version, said to be one, with its own version", () => {
    render(<Harness initial={[]} onTools={() => {}} />);
    const label = screen.getByRole("checkbox", { name: /previous version/ }).closest("label")!;
    expect(label.textContent).toContain("Codex (previous version) 0.1.0");
  });

  it("has one version of a tool at a time: ticking one unticks the other", () => {
    let latest: string[] = [];
    render(<Harness initial={["codex", "node"]} onTools={(tools) => (latest = tools)} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /previous version/ }));
    expect(latest).toEqual(["node", "codex-previous"]);
    fireEvent.click(screen.getByRole("checkbox", { name: /^Codex \d/ }));
    expect(latest).toEqual(["node", "codex"]);
    fireEvent.click(screen.getByRole("checkbox", { name: /^Codex \d/ }));
    expect(latest).toEqual(["node"]);
  });
});
