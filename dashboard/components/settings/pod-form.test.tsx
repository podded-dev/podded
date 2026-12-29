// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import type { Pod, Role } from "@/lib/contracts";
import { TOOL_CATALOG } from "@/lib/tool-catalog";

import { PodForm } from "./pod-form";

afterEach(cleanup);

const role: Role = {
  alias: "backend",
  repos: [],
  tools: ["claude-code"],
  egressHosts: [],
  mounts: [],
};

describe("PodForm tools", () => {
  it("lets a pod use the previous version of one of its role's tools", () => {
    let latest: Pod = {
      id: "alice-backend",
      role: "backend",
      owner: "Alice",
      developerKeys: [],
      state: "running",
    };
    function Harness() {
      const [pod, setPod] = useState(latest);
      return (
        <PodForm
          roles={[role]}
          tools={TOOL_CATALOG}
          value={pod}
          onChange={(next) => {
            latest = next;
            setPod(next);
          }}
          invalid={[]}
        />
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Choose this pod's tools/ }));
    fireEvent.click(screen.getByRole("switch", { name: /previous version of Claude Code/ }));
    expect(latest.tools).toEqual(["claude-code-previous"]);
  });
});
