// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { ReportedPod } from "@/lib/installations/pods";

import { PodsBlock } from "./pods-block";

afterEach(cleanup);

const FINGERPRINT = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";
const ready: ReportedPod = {
  id: "alice-backend",
  state: "ready",
  reason: null,
  ssh: { host: "192.168.1.20", port: 30100, fingerprint: FINGERPRINT },
};

function pod(id: string) {
  return screen.getByRole("listitem", { name: id });
}

describe("PodsBlock", () => {
  it("says when a pod's role's spend limit has stopped it, and only then", () => {
    render(
      <PodsBlock
        pods={[
          { ...ready, budget_reached: true },
          { ...ready, id: "bob-data" },
        ]}
      />,
    );
    expect(within(pod("alice-backend")).getByText(/Spend limit reached/)).toBeTruthy();
    expect(within(pod("bob-data")).queryByText(/Spend limit reached/)).toBeNull();
  });

  it("says how many tool calls each pod's AI agent made over 7 days, and the last one (#316)", () => {
    render(
      <PodsBlock
        pods={[
          { ...ready, actions: { count: 12, last: "2026-12-29T09:00:01Z", tool: "Bash" } },
          {
            ...ready,
            id: "bob-data",
            actions: { count: 1, last: "2026-12-24T17:42:05Z", tool: null },
          },
          { ...ready, id: "carol-web" },
        ]}
      />,
    );
    expect(pod("alice-backend").textContent).toMatch(
      /12 agent actions in the last 7 days, the last one Bash at 2026-12-29 09:00 UTC/,
    );
    expect(pod("bob-data").textContent).toMatch(
      /1 agent action in the last 7 days, the last one at 2026-12-24 17:42 UTC/,
    );
    expect(pod("carol-web").textContent).toMatch(/No agent action recorded in the last 7 days/);
  });

  it("says how many MCP calls each pod made over 7 days, the blocked ones and the last one (#349)", () => {
    render(
      <PodsBlock
        pods={[
          {
            ...ready,
            mcp: {
              count: 12,
              blocked: 3,
              last: "2026-12-29T09:00:03Z",
              server: "linear",
              tool: "delete_issue",
            },
          },
          {
            ...ready,
            id: "bob-data",
            mcp: {
              count: 1,
              blocked: 0,
              last: "2026-12-24T17:42:05Z",
              server: "linear",
              tool: null,
            },
          },
          { ...ready, id: "carol-web" },
        ]}
      />,
    );
    expect(pod("alice-backend").textContent).toMatch(
      /12 MCP calls in the last 7 days, 3 of them blocked, the last one linear delete_issue at 2026-12-29 09:00 UTC/,
    );
    expect(pod("bob-data").textContent).toMatch(
      /1 MCP call in the last 7 days, none blocked, the last one linear at 2026-12-24 17:42 UTC/,
    );
    expect(pod("carol-web").textContent).toMatch(/No MCP call in the last 7 days/);
  });

  it("says that what each action was stays on the machine, and how to export it", () => {
    const { container } = render(<PodsBlock pods={[ready]} />);
    expect(container.textContent).toMatch(/stays on the machine/);
    expect(
      screen.getByText(
        "sudo python3 /opt/private-ai/agent/private_ai_agent.py audit export --since YYYY-MM-DD",
      ).tagName,
    ).toBe("CODE");
  });

  it("gives the exact ssh command for a pod, with a button to copy it", () => {
    render(<PodsBlock pods={[ready]} />);
    const item = pod("alice-backend");
    expect(within(item).getByText("ssh -p 30100 dev@192.168.1.20").tagName).toBe("CODE");
    expect(
      within(item).getByRole("button", { name: "Copy the SSH command of alice-backend" }),
    ).toBeTruthy();
  });

  it("shows the host key fingerprint to compare with the one ssh asks about", () => {
    render(<PodsBlock pods={[ready]} />);
    const item = pod("alice-backend");
    expect(within(item).getByText(FINGERPRINT).tagName).toBe("CODE");
    expect(item.textContent).toMatch(/ED25519 key fingerprint/);
  });

  it("gives an SSH config entry for editors (VS Code Remote-SSH, Orca)", () => {
    const { container } = render(<PodsBlock pods={[ready]} />);
    expect(container.textContent).toContain(
      "Host alice-backend\n  HostName 192.168.1.20\n  Port 30100\n  User dev",
    );
    expect(
      screen.getByRole("button", { name: "Copy the SSH config entry of alice-backend" }),
    ).toBeTruthy();
  });

  it("says how each pod is, with the reason when it failed", () => {
    render(
      <PodsBlock
        pods={[
          ready,
          { id: "bob-data", state: "creating", reason: null, ssh: null },
          { id: "carol-web", state: "failed", reason: "An image could not be pulled." },
          { id: "dan-api", state: "stopped", reason: null, ssh: null },
        ]}
      />,
    );
    expect(pod("alice-backend").textContent).toMatch(/Ready/);
    expect(pod("bob-data").textContent).toMatch(/Creating/);
    expect(pod("carol-web").textContent).toMatch(/Failed.*An image could not be pulled\./);
    expect(pod("dan-api").textContent).toMatch(/Stopped/);
  });

  it("marks each pod's state with a badge, so a failed pod does not look like a ready one", () => {
    render(
      <PodsBlock
        pods={[
          ready,
          { id: "carol-web", state: "failed", reason: "An image could not be pulled." },
        ]}
      />,
    );
    const badge = (id: string) => pod(id).querySelector("[data-state]")!;
    expect(badge("alice-backend").getAttribute("data-state")).toBe("ready");
    expect(badge("alice-backend").textContent).toBe("Ready");
    expect(badge("carol-web").getAttribute("data-state")).toBe("failed");
    expect(badge("carol-web").className).not.toBe(badge("alice-backend").className);
    // An icon next to the word: the state is not carried by colour alone.
    expect(badge("carol-web").querySelector("svg")).toBeTruthy();
  });

  it("keeps each pod to one row: how to connect, and how to export, open only when asked", () => {
    const { container } = render(<PodsBlock pods={[ready, { ...ready, id: "bob-data" }]} />);
    const details = [...container.querySelectorAll("details")];
    expect(details.map((element) => element.open)).toEqual([false, false, false]);
    expect(details.map((element) => element.querySelector("summary")!.textContent)).toEqual([
      expect.stringMatching(/^alice-backend.*Connect$/),
      expect.stringMatching(/^bob-data.*Connect$/),
      "Export what each agent did",
    ]);
    // The state and the agent's actions are in the row itself, not behind it.
    expect(details[0].querySelector("summary")!.textContent).toMatch(/Ready.*No agent action/);
  });

  it("says when a pod has no SSH address yet, with no command to copy", () => {
    render(<PodsBlock pods={[{ id: "bob-data", state: "creating", reason: null, ssh: null }]} />);
    const item = pod("bob-data");
    expect(item.textContent).toMatch(/No SSH address yet/);
    expect(within(item).queryByRole("button")).toBeNull();
  });

  it("says when the machine has not reported its pods, or has none", () => {
    const { container, rerender } = render(<PodsBlock pods={null} />);
    expect(container.textContent).toMatch(/has not reported its pods yet/);
    rerender(<PodsBlock pods={[]} />);
    expect(container.textContent).toMatch(/No pods on this machine/);
  });
});
