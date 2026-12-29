// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Settings } from "@/lib/contracts";

const restoreSettings = vi.fn();
vi.mock("./actions", () => ({
  restoreSettings: (id: string, version: number, base: number | null) =>
    restoreSettings(id, version, base),
}));

import { HistoryList } from "./history-list";
import { summarizeVersions } from "./summarize-versions";

afterEach(cleanup);
beforeEach(() => restoreSettings.mockReset());

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const EMBED = { alias: "embed", ollama: "nomic-embed-text" };
const m15 = { alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" };
const m05 = { alias: "qwen-0.5b", ollama: "qwen2.5:0.5b" };

const settings = (chat: Settings["models"]["chat"], group: string[]): Settings => ({
  models: { chat, embedding: EMBED },
  groups: [{ alias: "hr", models: group }],
});

const rows = (extra: { settings: unknown }[] = []) =>
  summarizeVersions([
    {
      version: 1,
      settings: settings([m15], ["qwen-1.5b", "embed"]),
      createdAt: "2026-11-01T09:30:00+00:00",
      author: "ana@example.com",
    },
    {
      version: 2,
      settings: settings([m15, m05], ["qwen-1.5b", "qwen-0.5b", "embed"]),
      createdAt: "2026-11-02T14:05:00+00:00",
      author: null,
    },
    ...extra.map((e, i) => ({
      version: 3 + i,
      settings: e.settings,
      createdAt: "2026-11-03T08:00:00+00:00",
      author: "ana@example.com",
    })),
  ]);

const renderList = (value = rows()) =>
  render(<HistoryList installationId={INSTALLATION} rows={value} />);

const row = (version: number) => screen.getByRole("row", { name: new RegExp(`^v${version}\\b`) });

describe("HistoryList", () => {
  it("shows each version with its number, date, author and summary, newest first", () => {
    renderList();
    const [, newest, oldest] = screen.getAllByRole("row");
    expect(newest.textContent).toContain("v2");
    expect(newest.textContent).toContain("2 Nov 2026, 14:05 UTC");
    expect(newest.textContent).toContain("Unknown");
    expect(newest.textContent).toContain('Model "qwen-0.5b" added');
    expect(oldest.textContent).toContain("v1");
    expect(oldest.textContent).toContain("ana@example.com");
    expect(oldest.textContent).toContain("First version");
  });

  it("shows the whole settings of any version, also when the page is read-only", () => {
    // As on an archived installation: a disclosure still opens in a disabled fieldset.
    render(
      <fieldset disabled>
        <HistoryList installationId={INSTALLATION} rows={rows()} />
      </fieldset>,
    );
    const disclosure = within(row(1)).getByText("Settings of version 1").closest("details")!;
    expect(JSON.parse(disclosure.querySelector("pre")!.textContent!)).toEqual(
      settings([m15], ["qwen-1.5b", "embed"]),
    );
    expect(within(row(2)).getByText("Settings of version 2")).toBeTruthy();
  });

  it("offers a restore for older versions only, never for the latest", () => {
    renderList();
    expect(within(row(1)).getByRole("button", { name: /restore version 1/i })).toBeTruthy();
    expect(within(row(2)).queryByRole("button")).toBeNull();
  });

  it("offers no restore for a version whose settings cannot be read", () => {
    renderList(rows([{ settings: { broken: true } }, { settings: settings([m15], ["embed"]) }]));
    expect(within(row(3)).queryByRole("button")).toBeNull();
    expect(within(row(3)).getByText(/could not be read/i)).toBeTruthy();
  });

  it("lists what restoring changes and warns about downloads, before anything is saved", () => {
    renderList();
    fireEvent.click(screen.getByRole("button", { name: /restore version 1/i }));
    expect(screen.getByText('Model "qwen-0.5b" removed')).toBeTruthy();
    // Version 1 has no model to download: nothing to warn about.
    expect(screen.queryByText(/downloads a new model/i)).toBeNull();
    expect(restoreSettings).not.toHaveBeenCalled();
  });

  it("warns about the download when the old version has a model the current one lacks", () => {
    const value = summarizeVersions([
      {
        version: 1,
        settings: settings([m15, m05], ["embed"]),
        createdAt: "2026-11-01T09:30:00+00:00",
        author: null,
      },
      {
        version: 2,
        settings: settings([m15], ["embed"]),
        createdAt: "2026-11-02T09:30:00+00:00",
        author: null,
      },
    ]);
    renderList(value);
    fireEvent.click(screen.getByRole("button", { name: /restore version 1/i }));
    expect(screen.getByText(/downloads a new model/i).textContent).toContain("qwen2.5:0.5b");
  });

  it("restores on top of the latest version after confirmation and says which version it made", async () => {
    restoreSettings.mockResolvedValue({ status: "ok", version: 3 });
    renderList();
    fireEvent.click(screen.getByRole("button", { name: /restore version 1/i }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and restore" }));

    expect((await screen.findByRole("status")).textContent).toMatch(/version 1.*new version 3/i);
    expect(restoreSettings).toHaveBeenCalledWith(INSTALLATION, 1, 2);
  });

  it("says it is restoring, and takes no second click, until the server answers", async () => {
    let answer: (result: { status: "ok"; version: number }) => void = () => {};
    restoreSettings.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderList();
    fireEvent.click(screen.getByRole("button", { name: /restore version 1/i }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and restore" }));

    const waiting = await screen.findByRole("button", { name: "Restoring…" });
    expect(waiting).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Confirm and restore" })).toBeNull();

    answer({ status: "ok", version: 3 });
    expect((await screen.findByRole("status")).textContent).toMatch(/new version 3/i);
  });

  it("goes back to the list when the confirmation is cancelled", () => {
    renderList();
    fireEvent.click(screen.getByRole("button", { name: /restore version 1/i }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Confirm and restore" })).toBeNull();
    expect(restoreSettings).not.toHaveBeenCalled();
  });

  it("shows the reason when the restore is refused", async () => {
    restoreSettings.mockResolvedValue({
      status: "error",
      message: "Someone saved newer settings.",
    });
    renderList();
    fireEvent.click(screen.getByRole("button", { name: /restore version 1/i }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and restore" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Someone saved newer settings.",
    );
  });
});
