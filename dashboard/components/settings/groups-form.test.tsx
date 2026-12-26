// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Group, type Settings, settingsSchema } from "@/lib/contracts";

import { GroupsForm } from "./groups-form";

const MODELS = ["qwen-1.5b", "qwen-0.5b", "embed"];

const HR: Group = { alias: "hr", models: ["qwen-1.5b", "embed"] };
const IT: Group = { alias: "it", models: ["qwen-0.5b", "embed"] };

const onChange = vi.fn<(groups: Group[]) => void>();

/** The form with no parent: it shows `value` and reports changes, nothing more. */
function setup(value: Group[] = [HR, IT], models: readonly string[] = MODELS) {
  return render(<GroupsForm models={models} value={value} onChange={onChange} />);
}

/** The form inside a parent that keeps the groups, as the settings page does. */
function Harness({ initial, models = MODELS }: { initial: Group[]; models?: readonly string[] }) {
  const [groups, setGroups] = useState(initial);
  return (
    <>
      <GroupsForm models={models} value={groups} onChange={setGroups} />
      <output data-testid="groups">{JSON.stringify(groups)}</output>
    </>
  );
}
const saved = (): Group[] => JSON.parse(screen.getByTestId("groups").textContent ?? "[]");

const groupItem = (n: number) => screen.getByRole("listitem", { name: `Group ${n}` });
const aliasInput = (n: number) =>
  screen.getByLabelText(`Group alias of group ${n}`) as HTMLInputElement;
const rename = (n: number, alias: string) =>
  fireEvent.change(aliasInput(n), { target: { value: alias } });

beforeEach(() => onChange.mockReset());
afterEach(cleanup);

describe("the groups", () => {
  it("shows each group with its alias and the models it may use", () => {
    setup();
    expect(aliasInput(1).value).toBe("hr");
    expect(aliasInput(2).value).toBe("it");

    const first = within(groupItem(1));
    expect((first.getByRole("checkbox", { name: "qwen-1.5b" }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect((first.getByRole("checkbox", { name: "qwen-0.5b" }) as HTMLInputElement).checked).toBe(
      false,
    );
    expect((first.getByRole("checkbox", { name: "embed" }) as HTMLInputElement).checked).toBe(true);

    const second = within(groupItem(2));
    expect((second.getByRole("checkbox", { name: "qwen-0.5b" }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect((second.getByRole("checkbox", { name: "qwen-1.5b" }) as HTMLInputElement).checked).toBe(
      false,
    );
  });

  it("explains that webui is created automatically, and what happens to a removed model", () => {
    setup();
    const note = screen.getByRole("note").textContent ?? "";
    expect(note).toContain("webui");
    expect(note).toMatch(/created automatically/i);
    expect(note).toMatch(/remove a model/i);
    expect(note).toMatch(/from the groups/i);
  });

  it("says so when there are no models to choose from yet", () => {
    setup([{ alias: "hr", models: [] }], []);
    expect(within(groupItem(1)).getByText(/no models yet/i)).toBeTruthy();
    expect(within(groupItem(1)).queryAllByRole("checkbox")).toHaveLength(0);
  });
});

describe("adding a group", () => {
  it("adds a group with a name of its own and no models", () => {
    setup([HR]);
    fireEvent.click(screen.getByRole("button", { name: "Add a group" }));
    expect(onChange).toHaveBeenCalledWith([HR, { alias: "group", models: [] }]);
  });

  it.each([
    [["group"], "group-2"],
    [["group", "group-2"], "group-3"],
    [["group-2"], "group"],
    [["hr", "it"], "group"],
  ])("picks a name that is free when the groups are %j: %s", (aliases, expected) => {
    setup(aliases.map((alias) => ({ alias, models: [] })));
    fireEvent.click(screen.getByRole("button", { name: "Add a group" }));
    const added = onChange.mock.calls[0][0].at(-1);
    expect(added?.alias).toBe(expected);
  });

  it("starts with a name the contract accepts: the only thing missing is a model", () => {
    render(<Harness initial={[HR]} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a group" }));
    const alerts = screen.queryAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent).toMatch(/has no models/);
  });

  it("puts the cursor in the new group's name, ready to be renamed", () => {
    render(<Harness initial={[HR]} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a group" }));
    expect(document.activeElement).toBe(aliasInput(2));
  });

  it("works from an empty list", () => {
    render(<Harness initial={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a group" }));
    expect(saved()).toEqual([{ alias: "group", models: [] }]);
  });
});

describe("renaming a group", () => {
  it("changes only that group's alias, and keeps its models", () => {
    setup();
    rename(1, "people");
    expect(onChange).toHaveBeenCalledWith([{ alias: "people", models: HR.models }, IT]);
  });

  it("keeps the cursor in the field while typing (the field is not replaced)", () => {
    render(<Harness initial={[HR, IT]} />);
    const input = aliasInput(1);
    input.focus();
    rename(1, "h");
    rename(1, "hr-team");
    expect(aliasInput(1)).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(saved()[0].alias).toBe("hr-team");
  });
});

describe("inline validation", () => {
  it("shows nothing for groups that satisfy the contract", () => {
    setup();
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
    expect(aliasInput(1).getAttribute("aria-invalid")).toBeNull();
  });

  it.each([
    ["capital letters", "HR", /Use 1 to 40 lowercase letters/],
    ["spaces", "human resources", /Use 1 to 40 lowercase letters/],
    ["a leading dash", "-hr", /Use 1 to 40 lowercase letters/],
    ["nothing at all", "", /Use 1 to 40 lowercase letters/],
    ["more than 40 characters", "a".repeat(41), /Use 1 to 40 lowercase letters/],
  ])("refuses an alias with %s, next to the field", (_name, alias, message) => {
    render(<Harness initial={[HR, IT]} />);
    rename(1, alias);
    const input = aliasInput(1);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById(input.getAttribute("aria-describedby") ?? "");
    expect(error?.textContent).toMatch(message);
    expect(error?.getAttribute("role")).toBe("alert");
  });

  it("reserves webui, with the contract's own words", () => {
    render(<Harness initial={[HR, IT]} />);
    rename(2, "webui");
    const error = document.getElementById(aliasInput(2).getAttribute("aria-describedby") ?? "");
    expect(error?.textContent).toBe(
      'The group alias "webui" is reserved: it is created automatically with access to every model.',
    );
  });

  it("flags a duplicate on the second group, not the first", () => {
    render(<Harness initial={[HR, IT]} />);
    rename(2, "hr");
    expect(aliasInput(1).getAttribute("aria-invalid")).toBeNull();
    expect(aliasInput(2).getAttribute("aria-invalid")).toBe("true");
    expect(within(groupItem(2)).getByRole("alert").textContent).toBe(
      'The group alias "hr" is used more than once.',
    );
  });

  it("clears the error as soon as the alias is fixed", () => {
    render(<Harness initial={[HR, IT]} />);
    rename(1, "HR");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    rename(1, "hr-team");
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
    expect(aliasInput(1).hasAttribute("aria-describedby")).toBe(false);
  });

  it("asks for at least one group when there are none", () => {
    setup([]);
    expect(screen.getByRole("alert").textContent).toBe("Add at least one group.");
    expect(screen.queryByRole("list", { name: "Groups" })).toBeNull();
  });

  it("shows the problems of different groups at the same time, each next to its own field", () => {
    render(
      <Harness
        initial={[
          { alias: "webui", models: ["embed"] },
          { alias: "hr", models: ["embed"] },
          { alias: "hr", models: ["embed"] },
          { alias: "Bad Alias", models: ["embed"] },
        ]}
      />,
    );
    expect(within(groupItem(1)).getByRole("alert").textContent).toMatch(/reserved/);
    expect(within(groupItem(2)).queryAllByRole("alert")).toHaveLength(0);
    expect(within(groupItem(3)).getByRole("alert").textContent).toMatch(/more than once/);
    expect(within(groupItem(4)).getByRole("alert").textContent).toMatch(/Use 1 to 40 lowercase/);
  });

  it("removes a model from the group", () => {
    setup();
    fireEvent.click(within(groupItem(1)).getByRole("checkbox", { name: "embed" }));
    expect(onChange).toHaveBeenCalledWith([{ alias: "hr", models: ["qwen-1.5b"] }, IT]);
  });

  it("keeps the models in the order of the list, whichever was ticked first", () => {
    render(<Harness initial={[{ alias: "hr", models: [] }]} />);
    for (const name of ["embed", "qwen-0.5b", "qwen-1.5b"]) {
      fireEvent.click(within(groupItem(1)).getByRole("checkbox", { name }));
    }
    expect(saved()[0].models).toEqual(["qwen-1.5b", "qwen-0.5b", "embed"]);
  });

  it("lets a group be edited down to no models, and says it needs one next to that group", () => {
    render(<Harness initial={[{ alias: "hr", models: ["embed"] }, IT]} />);
    expect(screen.queryAllByRole("alert")).toHaveLength(0);

    fireEvent.click(within(groupItem(1)).getByRole("checkbox", { name: "embed" }));
    expect(saved()[0]).toEqual({ alias: "hr", models: [] });
    expect(within(groupItem(1)).getByRole("alert").textContent).toBe(
      'The group "hr" has no models. Choose at least one.',
    );
    // the other group is fine and says nothing
    expect(within(groupItem(2)).queryByRole("alert")).toBeNull();

    fireEvent.click(within(groupItem(1)).getByRole("checkbox", { name: "qwen-1.5b" }));
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("shows the message of a group that was added empty, until a model is chosen", () => {
    render(<Harness initial={[HR]} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a group" }));
    expect(within(groupItem(2)).getByRole("alert").textContent).toBe(
      'The group "group" has no models. Choose at least one.',
    );
  });
});

describe("a model that is removed upstream", () => {
  const stale: Group[] = [
    { alias: "hr", models: ["qwen-1.5b", "ghost"] },
    { alias: "it", models: ["ghost", "embed"] },
  ];

  it("is taken out of every group that had it, once, with everything else untouched", () => {
    setup(stale);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith([
      { alias: "hr", models: ["qwen-1.5b"] },
      { alias: "it", models: ["embed"] },
    ]);
  });

  it("is never shown, not even for the moment before the parent has applied the change", () => {
    setup(stale);
    expect(screen.queryByRole("checkbox", { name: /ghost/ })).toBeNull();
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("keeps the groups, even one left with no models", () => {
    render(<Harness initial={[{ alias: "hr", models: ["ghost"] }]} />);
    expect(saved()).toEqual([{ alias: "hr", models: [] }]);
  });

  it("disappears from the groups when the page removes it from the models", () => {
    function Page() {
      const [models, setModels] = useState<string[]>(MODELS);
      const [groups, setGroups] = useState<Group[]>([HR, IT]);
      return (
        <>
          <button onClick={() => setModels(["qwen-1.5b", "embed"])}>remove qwen-0.5b</button>
          <GroupsForm models={models} value={groups} onChange={setGroups} />
          <output data-testid="groups">{JSON.stringify(groups)}</output>
        </>
      );
    }
    render(<Page />);
    expect(saved()[1].models).toEqual(["qwen-0.5b", "embed"]);
    fireEvent.click(screen.getByRole("button", { name: "remove qwen-0.5b" }));
    expect(saved()).toEqual([HR, { alias: "it", models: ["embed"] }]);
    expect(screen.queryByRole("checkbox", { name: "qwen-0.5b" })).toBeNull();
  });

  it("does not loop: after the change there is nothing left to take out", () => {
    render(<Harness initial={stale} />);
    expect(saved()).toEqual([
      { alias: "hr", models: ["qwen-1.5b"] },
      { alias: "it", models: ["embed"] },
    ]);
  });

  it("is still taken out of a group when another change is made at the same time", () => {
    setup(stale);
    onChange.mockClear();
    // a parent that ignored the first call: the next change must not bring the model back
    fireEvent.click(within(groupItem(1)).getByRole("checkbox", { name: "embed" }));
    expect(onChange.mock.calls.at(-1)?.[0][0].models).toEqual(["qwen-1.5b", "embed"]);
  });

  it("asks for nothing when no model was removed", () => {
    setup();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("removing a group", () => {
  it("removes that group and leaves the others", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Remove group 1 (hr)" }));
    expect(onChange).toHaveBeenCalledWith([IT]);
  });

  it("removes the one that was clicked, wherever it is in the list", () => {
    const THREE: Group[] = [HR, IT, { alias: "ops", models: ["embed"] }];
    setup(THREE);
    fireEvent.click(screen.getByRole("button", { name: "Remove group 2 (it)" }));
    expect(onChange).toHaveBeenLastCalledWith([HR, THREE[2]]);
    fireEvent.click(screen.getByRole("button", { name: "Remove group 3 (ops)" }));
    expect(onChange).toHaveBeenLastCalledWith([HR, IT]);
  });

  it("can remove the last one, and then asks for another", () => {
    render(<Harness initial={[HR]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove group 1 (hr)" }));
    expect(saved()).toEqual([]);
    expect(screen.getByRole("alert").textContent).toBe("Add at least one group.");
  });

  it("names a group by its number when its alias is empty", () => {
    setup([{ alias: "", models: [] }]);
    expect(screen.getByRole("button", { name: "Remove group 1" })).toBeTruthy();
  });

  it("moves the cursor to the add button, which stays, when the group goes", () => {
    render(<Harness initial={[HR, IT]} />);
    const remove = screen.getByRole("button", { name: "Remove group 2 (it)" });
    remove.focus();
    fireEvent.click(remove);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add a group" }));
  });
});

describe("what the form produces", () => {
  const models: Settings["models"] = {
    chat: [
      { alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" },
      { alias: "qwen-0.5b", ollama: "qwen2.5:0.5b" },
    ],
    embedding: { alias: "embed", ollama: "nomic-embed-text" },
  };

  it("satisfies Contract 1 after every kind of valid change", () => {
    render(<Harness initial={[HR]} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a group" }));
    rename(2, "people");
    fireEvent.click(within(groupItem(2)).getByRole("checkbox", { name: "qwen-0.5b" }));
    fireEvent.click(within(groupItem(1)).getByRole("checkbox", { name: "embed" }));
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
    expect(settingsSchema.safeParse({ models, groups: saved() }).success).toBe(true);
  });

  it("shows an error exactly when the schema would refuse (spot checks)", () => {
    for (const [alias, accepted] of [
      ["hr-team", true],
      ["HR", false],
      ["webui", false],
      ["it", false],
    ] as const) {
      cleanup();
      render(<Harness initial={[HR, IT]} />);
      rename(1, alias);
      const hasError = screen.queryAllByRole("alert").length > 0;
      expect(hasError).toBe(!accepted);
      expect(settingsSchema.safeParse({ models, groups: saved() }).success).toBe(accepted);
    }
  });
});

describe("the component itself", () => {
  it("does not call onChange when it is shown", () => {
    setup();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not change what it was given: the groups it receives can be frozen", () => {
    const deepFreeze = <T,>(object: T): T => {
      Object.values(object as object).forEach(
        (v) => typeof v === "object" && v !== null && deepFreeze(v),
      );
      return Object.freeze(object);
    };
    const groups = deepFreeze(structuredClone([HR, IT]));
    setup(groups, deepFreeze([...MODELS]));
    rename(1, "people");
    fireEvent.click(within(groupItem(2)).getByRole("checkbox", { name: "qwen-1.5b" }));
    fireEvent.click(screen.getByRole("button", { name: "Add a group" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove group 1 (hr)" }));
    expect(groups).toEqual([HR, IT]);
    expect(onChange).toHaveBeenCalledTimes(4);
  });

  it("fetches nothing", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Add a group" }));
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("renders aliases as plain text, never as markup", () => {
    setup([{ alias: "<img src=x onerror=alert(1)>", models: ["<b>x</b>"] }]);
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("b")).toBeNull();
  });
});
