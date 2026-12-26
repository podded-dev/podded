// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CatalogModel } from "@/lib/catalog";
import type { Settings } from "@/lib/contracts";

const saveSettings = vi.fn();
vi.mock("./actions", () => ({
  saveSettings: (id: string, base: number | null, value: unknown) => saveSettings(id, base, value),
}));

import { SettingsEditor } from "./settings-editor";

afterEach(cleanup);
beforeEach(() => saveSettings.mockReset());

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";

const catalogModel = (overrides: Partial<CatalogModel>): CatalogModel => ({
  id: "id",
  alias: "alias",
  ollamaName: "name",
  displayName: "Name",
  kind: "chat",
  useLabel: "Fast",
  goodFor: "Good for tests.",
  languages: "English",
  speedHint: "Fast on a CPU (estimate).",
  licenseUrl: null,
  licenseCheckedOn: null,
  license: "Apache-2.0",
  commercialUse: "yes",
  licenseVerified: true,
  minRamGb: 2,
  sizeGb: 1,
  ...overrides,
});

const CATALOG = [
  catalogModel({ alias: "qwen-0.5b", ollamaName: "qwen2.5:0.5b", displayName: "Qwen 0.5B" }),
  catalogModel({ alias: "qwen-1.5b", ollamaName: "qwen2.5:1.5b", displayName: "Qwen 1.5B" }),
  catalogModel({
    alias: "embed",
    ollamaName: "nomic-embed-text",
    displayName: "Nomic Embed",
    kind: "embedding",
  }),
];

const SAVED: Settings = {
  models: {
    chat: [{ alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" }],
    embedding: { alias: "embed", ollama: "nomic-embed-text" },
  },
  groups: [{ alias: "hr", models: ["qwen-1.5b", "embed"] }],
};

function renderEditor(initial: Settings = SAVED, baseVersion: number | null = 4) {
  return render(
    <SettingsEditor
      installationId={INSTALLATION}
      catalog={CATALOG}
      hardware={null}
      initial={initial}
      baseVersion={baseVersion}
    />,
  );
}

const addModel = () => fireEvent.click(screen.getAllByRole("button", { name: /add/i })[0]);

describe("SettingsEditor", () => {
  it("refuses to save when nothing changed", () => {
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    expect(screen.getByRole("alert").textContent).toMatch(/nothing changed/i);
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("lets a first version be saved as is, because there is nothing to compare with", () => {
    renderEditor(SAVED, null);
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    expect(screen.getByRole("button", { name: "Confirm and save" })).toBeTruthy();
  });

  it("lists the changes and warns about downloads before saving", () => {
    renderEditor();
    addModel();
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));

    expect(screen.getByText('Model "qwen-0.5b" added')).toBeTruthy();
    expect(screen.getByText(/downloads a new model/i).textContent).toContain("qwen2.5:0.5b");
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("saves only after confirmation and shows the new version", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    renderEditor();
    addModel();
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));

    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/version 5/i));
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(saveSettings.mock.calls[0][0]).toBe(INSTALLATION);
    expect(saveSettings.mock.calls[0][1]).toBe(4);
    expect(saveSettings.mock.calls[0][2]).toMatchObject({
      models: { chat: [{ alias: "qwen-1.5b" }, { alias: "qwen-0.5b" }] },
    });
  });

  it("saves the next change on top of the version it just made", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    renderEditor();
    addModel();
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /remove qwen 0\.5b/i }));
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    saveSettings.mockResolvedValue({ status: "ok", version: 6 });
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(2));
    expect(saveSettings.mock.calls[1][1]).toBe(5);
  });

  it("lets a change of order alone be saved, and says so", () => {
    const twoModels: Settings = {
      models: {
        chat: [
          { alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" },
          { alias: "qwen-0.5b", ollama: "qwen2.5:0.5b" },
        ],
        embedding: SAVED.models.embedding,
      },
      groups: [{ alias: "hr", models: ["embed"] }],
    };
    renderEditor(twoModels);
    // Taking a model out and adding it back puts it last: same models, other order.
    fireEvent.click(screen.getByRole("button", { name: /remove qwen 1\.5b/i }));
    fireEvent.click(screen.getByRole("button", { name: /add qwen 1\.5b/i }));
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/order of the models or groups changed/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirm and save" })).toBeTruthy();
  });

  it("goes back to editing when the confirmation is cancelled", () => {
    renderEditor();
    addModel();
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Confirm and save" })).toBeNull();
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("shows the reason when the save is refused", async () => {
    saveSettings.mockResolvedValue({ status: "error", message: "You are not allowed to do that." });
    renderEditor();
    addModel();
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("You are not allowed to do that."),
    );
  });
});
