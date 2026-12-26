// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CatalogModel } from "@/lib/catalog";
import { type Hardware, type Settings, settingsSchema } from "@/lib/contracts";

import { ModelsForm } from "./models-form";

type Models = Settings["models"];

const catalogModel = (overrides: Partial<CatalogModel>): CatalogModel => ({
  id: "00000000-0000-4000-8000-000000000000",
  alias: "qwen2.5-1.5b",
  ollamaName: "qwen2.5:1.5b",
  displayName: "Qwen 2.5 1.5B",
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
  minRamGb: 4,
  sizeGb: 0.99,
  ...overrides,
});

const QWEN_15 = catalogModel({});
const QWEN_05 = catalogModel({
  alias: "qwen2.5-0.5b",
  ollamaName: "qwen2.5:0.5b",
  displayName: "Qwen 2.5 0.5B",
  minRamGb: 2,
  sizeGb: 0.4,
});
const RESTRICTED = catalogModel({
  alias: "llama-x",
  ollamaName: "llama-x:8b",
  displayName: "Llama X 8B",
  license: "Community License",
  commercialUse: "restricted",
  minRamGb: 8,
  sizeGb: 4.7,
});
const UNKNOWN = catalogModel({
  alias: "mystery",
  ollamaName: "mystery:1b",
  displayName: "Mystery 1B",
  license: null,
  commercialUse: "unknown",
  minRamGb: null,
  sizeGb: null,
});
const EMBED = catalogModel({
  alias: "nomic-embed-text",
  ollamaName: "nomic-embed-text",
  displayName: "Nomic Embed Text v1.5",
  kind: "embedding",
  minRamGb: 1,
  sizeGb: 0.27,
});

const CATALOG = [QWEN_15, QWEN_05, RESTRICTED, UNKNOWN, EMBED];

const embedding = { alias: "nomic-embed-text", ollama: "nomic-embed-text" };
const only15: Models = { chat: [{ alias: "qwen2.5-1.5b", ollama: "qwen2.5:1.5b" }], embedding };
const both: Models = {
  chat: [
    { alias: "qwen2.5-1.5b", ollama: "qwen2.5:1.5b" },
    { alias: "qwen2.5-0.5b", ollama: "qwen2.5:0.5b" },
  ],
  embedding,
};

const onChange = vi.fn<(models: Models) => void>();

function setup(
  value: Models = only15,
  catalog: CatalogModel[] = CATALOG,
  hardware: Hardware | null = null,
) {
  const view = render(
    <ModelsForm catalog={catalog} hardware={hardware} value={value} onChange={onChange} />,
  );
  return view;
}

/** The list item of a model, found by its name. */
const itemOf = (name: string) => screen.getByRole("listitem", { name });

beforeEach(() => onChange.mockReset());
afterEach(cleanup);

describe("the models in use", () => {
  it("lists each chosen chat model with its size, minimum RAM and license", () => {
    setup(both);
    const item = within(screen.getByRole("list", { name: "Chat models in use" }));
    const first = item.getByRole("listitem", { name: "Qwen 2.5 1.5B" });
    expect(first.textContent).toContain("0.99 GB");
    expect(first.textContent).toContain("4 GB");
    expect(first.textContent).toContain("Apache-2.0");
    expect(first.textContent).toContain("Commercial use: yes");
    const second = item.getByRole("listitem", { name: "Qwen 2.5 0.5B" });
    expect(second.textContent).toContain("0.4 GB");
    expect(second.textContent).toContain("2 GB");
  });

  it("says the RAM is an estimate", () => {
    setup();
    expect(itemOf("Qwen 2.5 1.5B").textContent).toMatch(/estimate/i);
  });

  it("says so when a size or RAM figure is not known", () => {
    setup({ chat: [{ alias: "mystery", ollama: "mystery:1b" }], embedding });
    const text = itemOf("Mystery 1B").textContent ?? "";
    expect(text).toContain("size unknown");
    expect(text).toContain("RAM unknown");
    expect(text).toContain("No license on record");
    expect(text).toContain("Commercial use: unknown");
  });

  it("shows a model that is no longer in the catalog, by its alias, and still lets it go", () => {
    setup(
      {
        chat: [
          { alias: "qwen2.5-1.5b", ollama: "qwen2.5:1.5b" },
          { alias: "old-model", ollama: "old:7b" },
        ],
        embedding,
      },
      [QWEN_15, EMBED],
    );
    const item = itemOf("old-model");
    expect(item.textContent).toContain("Not in the catalog any more");
    fireEvent.click(within(item).getByRole("button", { name: "Remove old-model" }));
    expect(onChange).toHaveBeenCalledWith({
      chat: [{ alias: "qwen2.5-1.5b", ollama: "qwen2.5:1.5b" }],
      embedding,
    });
  });

  it("notes a license that no person has checked yet", () => {
    setup({ chat: [{ alias: "qwen2.5-1.5b", ollama: "qwen2.5:1.5b" }], embedding }, [
      catalogModel({ licenseVerified: false }),
      EMBED,
    ]);
    expect(itemOf("Qwen 2.5 1.5B").textContent).toMatch(/not checked by a person yet/i);
  });

  it("does not say that for a license a person has checked", () => {
    setup();
    expect(itemOf("Qwen 2.5 1.5B").textContent).not.toMatch(/not checked by a person yet/i);
  });
});

describe("removing a model", () => {
  it("removes the model and leaves the others and the embedding model as they were", () => {
    setup(both);
    fireEvent.click(screen.getByRole("button", { name: "Remove Qwen 2.5 0.5B" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      chat: [{ alias: "qwen2.5-1.5b", ollama: "qwen2.5:1.5b" }],
      embedding,
    });
  });

  it("keeps at least one: the last model cannot be removed, and the form says why", () => {
    setup(only15);
    const button = screen.getByRole("button", {
      name: "Remove Qwen 2.5 1.5B",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/at least one chat model/i)).toBeTruthy();
    fireEvent.click(button);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("lets either of two models go", () => {
    setup(both);
    for (const name of ["Remove Qwen 2.5 1.5B", "Remove Qwen 2.5 0.5B"]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(false);
    }
  });
});

describe("an installation with no chat model yet", () => {
  it("asks for one instead of telling the person to add another before removing", () => {
    setup({ chat: [], embedding });
    expect(screen.getByText(/add at least one chat model/i)).toBeTruthy();
    expect(screen.queryByText(/keep at least one chat model/i)).toBeNull();
    expect(screen.queryByRole("list", { name: "Chat models in use" })).toBeNull();
  });
});

describe("keyboard and screen reader users", () => {
  it("move focus to the list of models in use after a model is removed, not to nowhere", () => {
    setup(both);
    const remove = screen.getByRole("button", { name: "Remove Qwen 2.5 0.5B" });
    remove.focus();
    fireEvent.click(remove);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Chat models in use" }),
    );
  });

  it("and after a model is added", () => {
    setup(only15);
    const add = screen.getByRole("button", { name: "Add Qwen 2.5 0.5B" });
    add.focus();
    fireEvent.click(add);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Chat models in use" }),
    );
  });

  it("do not lose focus when a blocked Add is clicked", () => {
    setup(only15);
    const add = screen.getByRole("button", { name: "Add Llama X 8B" });
    fireEvent.click(add);
    expect(document.activeElement).not.toBe(
      screen.getByRole("heading", { name: "Chat models in use" }),
    );
  });

  it("are told why the last model cannot be removed", () => {
    setup(only15);
    const remove = screen.getByRole("button", { name: "Remove Qwen 2.5 1.5B" });
    const reason = document.getElementById(remove.getAttribute("aria-describedby") ?? "");
    expect(reason?.textContent).toMatch(/at least one chat model/i);
  });

  it("are not pointed at a reason when removing is allowed", () => {
    setup(both);
    expect(
      screen.getByRole("button", { name: "Remove Qwen 2.5 1.5B" }).hasAttribute("aria-describedby"),
    ).toBe(false);
  });
});

describe("adding a model", () => {
  it("offers the catalog's chat models that are not in use yet, and never an embedding model", () => {
    setup(only15);
    const available = within(screen.getByRole("list", { name: "Models you can add" }));
    const names = available.getAllByRole("listitem").map((li) => li.getAttribute("aria-label"));
    expect(names).toEqual(["Qwen 2.5 0.5B", "Llama X 8B", "Mystery 1B"]);
  });

  it("adds a model whose license allows commercial use with one click", () => {
    setup(only15);
    fireEvent.click(screen.getByRole("button", { name: "Add Qwen 2.5 0.5B" }));
    expect(onChange).toHaveBeenCalledWith({
      chat: [
        { alias: "qwen2.5-1.5b", ollama: "qwen2.5:1.5b" },
        { alias: "qwen2.5-0.5b", ollama: "qwen2.5:0.5b" },
      ],
      embedding,
    });
  });

  it("uses the catalog's alias and Ollama name, so what is saved satisfies Contract 1", () => {
    setup(only15);
    fireEvent.click(screen.getByRole("button", { name: "Add Qwen 2.5 0.5B" }));
    const next = onChange.mock.calls[0][0];
    const settings = {
      models: next,
      groups: [{ alias: "staff", models: next.chat.map((m) => m.alias) }],
    };
    expect(settingsSchema.safeParse(settings).success).toBe(true);
  });

  it("shows no warning and no confirmation for a model whose license allows commercial use", () => {
    setup(only15);
    const item = itemOf("Qwen 2.5 0.5B");
    expect(within(item).queryByRole("note")).toBeNull();
    expect(within(item).queryByRole("checkbox")).toBeNull();
  });

  it("offers nothing to add, and says so, when every chat model is in use", () => {
    setup({
      chat: [
        ...both.chat,
        { alias: "llama-x", ollama: "llama-x:8b" },
        { alias: "mystery", ollama: "mystery:1b" },
      ],
      embedding,
    });
    expect(screen.queryByRole("list", { name: "Models you can add" })).toBeNull();
    expect(screen.getByText(/every model in the catalog is already in use/i)).toBeTruthy();
  });

  it("does not offer a model whose alias is already taken, even under another Ollama name", () => {
    setup({ chat: [{ alias: "llama-x", ollama: "something-else:1b" }], embedding });
    expect(screen.queryByRole("button", { name: "Add Llama X 8B" })).toBeNull();
  });
});

describe.each([
  ["restricted", RESTRICTED, /restricted/i],
  ["unknown", UNKNOWN, /could not confirm/i],
])("a model whose commercial use is %s", (_use, model, warning) => {
  const name = model.displayName;

  it("shows a warning next to it", () => {
    setup(only15);
    const note = within(itemOf(name)).getByRole("note");
    expect(note.textContent).toMatch(warning);
  });

  it("cannot be added until the license has been confirmed", () => {
    setup(only15);
    const add = screen.getByRole("button", { name: `Add ${name}` }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.click(add);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("is added once the person says they have checked the license", () => {
    setup(only15);
    fireEvent.click(
      within(itemOf(name)).getByRole("checkbox", { name: /I have checked the license/ }),
    );
    const add = screen.getByRole("button", { name: `Add ${name}` }) as HTMLButtonElement;
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    expect(onChange).toHaveBeenCalledWith({
      chat: [
        { alias: "qwen2.5-1.5b", ollama: "qwen2.5:1.5b" },
        { alias: model.alias, ollama: model.ollamaName },
      ],
      embedding,
    });
  });

  it("is blocked again when the confirmation is taken back", () => {
    setup(only15);
    const box = within(itemOf(name)).getByRole("checkbox", { name: /I have checked the license/ });
    fireEvent.click(box);
    fireEvent.click(box);
    expect(
      (screen.getByRole("button", { name: `Add ${name}` }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("the confirmation of a license", () => {
  it("belongs to one model: confirming one does not unlock another", () => {
    setup(only15);
    fireEvent.click(within(itemOf("Llama X 8B")).getByRole("checkbox"));
    expect(
      (screen.getByRole("button", { name: "Add Llama X 8B" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Add Mystery 1B" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("survives the page around the form re-rendering (the settings page does that all the time)", () => {
    const { rerender } = setup(only15);
    fireEvent.click(within(itemOf("Llama X 8B")).getByRole("checkbox"));
    rerender(
      <ModelsForm
        catalog={[...CATALOG]}
        hardware={null}
        value={{ ...only15 }}
        onChange={onChange}
      />,
    );
    expect((within(itemOf("Llama X 8B")).getByRole("checkbox") as HTMLInputElement).checked).toBe(
      true,
    );
    expect(
      (screen.getByRole("button", { name: "Add Llama X 8B" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("starts unchecked again when the model is added, removed and offered again", () => {
    const { rerender } = setup(only15);
    fireEvent.click(within(itemOf("Llama X 8B")).getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Add Llama X 8B" }));
    const added = onChange.mock.calls[0][0];

    rerender(<ModelsForm catalog={CATALOG} hardware={null} value={added} onChange={onChange} />);
    rerender(<ModelsForm catalog={CATALOG} hardware={null} value={only15} onChange={onChange} />);

    const box = within(itemOf("Llama X 8B")).getByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Add Llama X 8B" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("is not asked again for a restricted model that is already in the settings", () => {
    setup({ chat: [{ alias: "llama-x", ollama: "llama-x:8b" }], embedding });
    expect(within(itemOf("Llama X 8B")).queryByRole("checkbox")).toBeNull();
  });
});

describe("the embedding model", () => {
  it("is shown read-only, with its name and why it is fixed", () => {
    setup();
    const section = screen.getByRole("region", { name: "Embedding model" });
    expect(section.textContent).toContain("Nomic Embed Text v1.5");
    expect(section.textContent).toMatch(/re-?index/i);
    expect(within(section).queryByRole("button")).toBeNull();
    expect(within(section).queryByRole("textbox")).toBeNull();
    expect(within(section).queryByRole("combobox")).toBeNull();
  });

  it("falls back to its alias when the catalog does not have it", () => {
    setup(only15, [QWEN_15]);
    expect(screen.getByRole("region", { name: "Embedding model" }).textContent).toContain(
      "nomic-embed-text",
    );
  });

  it("is passed through untouched by every change", () => {
    setup(both);
    fireEvent.click(screen.getByRole("button", { name: "Remove Qwen 2.5 0.5B" }));
    expect(onChange.mock.calls[0][0].embedding).toBe(both.embedding);
  });
});

describe("the component itself", () => {
  it("does not call onChange when it is shown", () => {
    setup(both);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not change what it was given: the value it receives can be frozen", () => {
    const deepFreeze = <T,>(object: T): T => {
      Object.values(object as object).forEach(
        (v) => typeof v === "object" && v !== null && deepFreeze(v),
      );
      return Object.freeze(object);
    };
    const frozen = deepFreeze(structuredClone(both));
    render(
      <ModelsForm
        catalog={deepFreeze(structuredClone(CATALOG))}
        hardware={null}
        value={frozen}
        onChange={onChange}
      />,
    );
    // adding and removing build new values; a write to a frozen one would throw in strict mode
    fireEvent.click(screen.getByRole("button", { name: "Remove Qwen 2.5 0.5B" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Llama X 8B" }));
    expect(frozen).toEqual(both);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("fetches nothing", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    setup(both);
    fireEvent.click(screen.getByRole("button", { name: "Remove Qwen 2.5 0.5B" }));
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("renders a model name as plain text, never as markup", () => {
    const evil = catalogModel({
      alias: "evil",
      ollamaName: "evil:1b",
      displayName: "<img src=x onerror=alert(1)>",
    });
    setup(only15, [QWEN_15, evil, EMBED]);
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByRole("button", { name: "Add <img src=x onerror=alert(1)>" })).toBeTruthy();
  });
});

const machine = (overrides: Partial<Hardware> = {}): Hardware => ({
  ram_mb: 32 * 1024,
  disk_free_mb: 500 * 1024,
  cpu_cores: 8,
  gpu_count: 0,
  gpu_memory_mb: 0,
  ...overrides,
});

describe("the library: facts, search and filter", () => {
  it("shows what each model is for, its languages, its speed and its licence link", () => {
    setup(only15, [
      QWEN_15,
      catalogModel({
        alias: "big",
        ollamaName: "big:8b",
        displayName: "Big 8B",
        useLabel: "Deep",
        goodFor: "Long documents.",
        languages: "French and English",
        speedHint: "Slow on a CPU (estimate).",
        license: "Apache-2.0",
        licenseUrl: "https://example.org/license",
        licenseCheckedOn: "2026-11-12",
      }),
    ]);
    const item = itemOf("Big 8B");
    const text = item.textContent ?? "";
    for (const part of [
      "Deep",
      "Long documents.",
      "French and English",
      "Slow on a CPU",
      "checked 2026-11-12",
    ]) {
      expect(text).toContain(part);
    }
    expect(within(item).getByRole("link", { name: "Apache-2.0" }).getAttribute("href")).toBe(
      "https://example.org/license",
    );
  });

  it("filters by search text and by use, and says when nothing matches", () => {
    setup(only15, [
      QWEN_15,
      catalogModel({ alias: "a", ollamaName: "a:1b", displayName: "Alpha", useLabel: "Fast" }),
      catalogModel({
        alias: "d",
        ollamaName: "d:1b",
        displayName: "Delta",
        useLabel: "Deep",
        goodFor: "Contracts.",
      }),
    ]);
    const list = () => screen.queryByRole("list", { name: "Models you can add" });
    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "contracts" } });
    expect(
      within(list()!)
        .getAllByRole("listitem")
        .map((li) => li.getAttribute("aria-label")),
    ).toEqual(["Delta"]);
    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Use"), { target: { value: "Fast" } });
    expect(
      within(list()!)
        .getAllByRole("listitem")
        .map((li) => li.getAttribute("aria-label")),
    ).toEqual(["Alpha"]);
    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "zzz" } });
    expect(list()).toBeNull();
    expect(screen.getByText("No model matches your search.")).toBeTruthy();
  });

  it("offers only the uses that exist among the models to add", () => {
    setup(only15, [
      QWEN_15,
      catalogModel({ alias: "d", ollamaName: "d:1b", displayName: "Delta", useLabel: "Deep" }),
    ]);
    const options = within(screen.getByLabelText("Use"))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual(["All", "Deep"]);
  });
});

describe("the library: does it fit this machine?", () => {
  const SMALL = catalogModel({
    alias: "s",
    ollamaName: "s:1b",
    displayName: "Small",
    minRamGb: 4,
    sizeGb: 1,
  });
  const HUGE = catalogModel({
    alias: "h",
    ollamaName: "h:70b",
    displayName: "Huge",
    minRamGb: 48,
    sizeGb: 40,
  });
  const TIGHT = catalogModel({
    alias: "t",
    ollamaName: "t:8b",
    displayName: "Tight",
    minRamGb: 30,
    sizeGb: 5,
  });

  it("says unknown, and that the machine has not reported, before any report", () => {
    setup(only15, [QWEN_15, SMALL], null);
    expect(itemOf("Small").textContent).toContain("Fit unknown");
    expect(screen.getByText(/has not reported its hardware yet/)).toBeTruthy();
  });

  it("shows the machine's facts and says that models run on the CPU", () => {
    setup(only15, [QWEN_15, SMALL], machine({ gpu_count: 1, gpu_memory_mb: 24 * 1024 }));
    const text = document.body.textContent ?? "";
    expect(text).toContain("32 GB RAM");
    expect(text).toContain("500 GB free disk");
    expect(text).toContain("8 CPU cores");
    expect(text).toContain("1 GPU (not used yet)");
    expect(text).toContain("Models run on the CPU");
    expect(text).not.toMatch(/GPU memory|24 GB VRAM/i);
  });

  it("badges fits, tight and too big", () => {
    setup(only15, [QWEN_15, SMALL, TIGHT, HUGE], machine());
    expect(itemOf("Small").textContent).toContain("Fits this machine");
    expect(itemOf("Tight").textContent).toContain("Tight");
    expect(itemOf("Huge").textContent).toContain("Too big for this machine");
  });

  it("does not block a model that is too big: it asks for a confirmation that states why", () => {
    setup(only15, [QWEN_15, HUGE], machine());
    const item = itemOf("Huge");
    expect(item.textContent).toMatch(/needs about 48 GB of RAM and this machine has 32 GB/);
    const add = within(item).getByRole("button", { name: "Add Huge" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.click(add);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(item).getByLabelText(/I understand it does not fit this machine/));
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    expect(onChange).toHaveBeenCalledWith({
      chat: [...only15.chat, { alias: "h", ollama: "h:70b" }],
      embedding,
    });
  });

  it("adds a model that fits, or is tight, straight away", () => {
    setup(only15, [QWEN_15, TIGHT], machine());
    const add = within(itemOf("Tight")).getByRole("button", {
      name: "Add Tight",
    }) as HTMLButtonElement;
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe("the library: advanced, a model of your own", () => {
  const open = () => {
    fireEvent.click(screen.getByText("Advanced: use any Ollama model"));
  };
  const fill = (alias: string, ollama: string) => {
    fireEvent.change(screen.getByLabelText("Alias"), { target: { value: alias } });
    fireEvent.change(screen.getByLabelText("Ollama model name"), { target: { value: ollama } });
    fireEvent.click(screen.getByRole("button", { name: "Add my own model" }));
  };

  it("is marked advanced and says nothing is known about the model", () => {
    setup();
    expect(screen.getByText("Advanced: use any Ollama model")).toBeTruthy();
    expect(document.body.textContent).toContain("we cannot say whether it fits this machine");
  });

  it("adds a model typed by name, with Contract 1's rules", () => {
    setup();
    open();
    fill("mistral", "mistral:7b");
    expect(onChange).toHaveBeenCalledWith({
      chat: [...only15.chat, { alias: "mistral", ollama: "mistral:7b" }],
      embedding,
    });
    expect(
      settingsSchema.safeParse({
        models: onChange.mock.calls[0][0],
        groups: [{ alias: "g", models: ["mistral"] }],
      }).success,
    ).toBe(true);
  });

  it.each([
    ["an alias with capitals", "Mistral", "mistral:7b", /lowercase letters/],
    ["an Ollama name with YAML syntax", "m", "a: b", /Ollama model name/],
    ["an alias already used", "qwen2.5-1.5b", "other:1b", /already used/],
    ["the embedding alias", "nomic-embed-text", "other:1b", /already used/],
    ["a model already in use", "other", "qwen2.5:1.5b", /already in use/],
  ])("refuses %s", (_name, alias, ollama, message) => {
    setup();
    open();
    fill(alias, ollama);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(message);
  });
});
