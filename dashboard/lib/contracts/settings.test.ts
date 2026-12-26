import { describe, expect, it } from "vitest";

import {
  NO_GROUPS_MESSAGE,
  aliasSchema,
  settingsSchema,
  validateGroups,
  type Settings,
} from "./settings";

const valid: Settings = {
  models: {
    chat: [
      { alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" },
      { alias: "qwen-0.5b", ollama: "qwen2.5:0.5b" },
    ],
    embedding: { alias: "embed", ollama: "nomic-embed-text" },
  },
  groups: [
    { alias: "hr", models: ["qwen-1.5b", "embed"] },
    { alias: "it", models: ["qwen-0.5b", "embed"] },
  ],
};

function clone(): Settings {
  return structuredClone(valid);
}

/** Messages of every issue, with its path, so tests can assert on what a form would show. */
function problems(input: unknown) {
  const result = settingsSchema.safeParse(input);
  if (result.success) return [];
  return result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
}

describe("settingsSchema", () => {
  it("accepts the example from the contract", () => {
    expect(settingsSchema.parse(valid)).toEqual(valid);
  });

  describe("aliases", () => {
    it.each(["a", "qwen-1.5b", "0abc", "a.b-c", "x".repeat(40)])("accepts %s", (alias) => {
      expect(aliasSchema.safeParse(alias).success).toBe(true);
    });

    it.each(["", "-abc", ".abc", "Abc", "a b", "a_b", "x".repeat(41), "é"])(
      "rejects %j",
      (alias) => {
        const result = aliasSchema.safeParse(alias);
        expect(result.success).toBe(false);
      },
    );

    it("explains the allowed format in plain words", () => {
      const result = aliasSchema.safeParse("Bad Alias");
      expect(result.success ? "" : result.error.issues[0].message).toMatch(
        /lowercase letters, digits, dots and dashes/i,
      );
    });
  });

  describe("models", () => {
    it("requires at least one chat model", () => {
      const s = clone();
      s.models.chat = [];
      s.groups = [{ alias: "hr", models: ["embed"] }];
      expect(problems(s)).toContainEqual({
        path: "models.chat",
        message: "Add at least one chat model.",
      });
    });

    it("rejects duplicate chat aliases and points at the second one", () => {
      const s = clone();
      s.models.chat[1].alias = "qwen-1.5b";
      s.groups = [{ alias: "hr", models: ["qwen-1.5b", "embed"] }];
      expect(problems(s)).toContainEqual({
        path: "models.chat.1.alias",
        message: 'The model alias "qwen-1.5b" is used more than once.',
      });
    });

    it("requires an embedding model", () => {
      const s: Record<string, unknown> = { ...clone() };
      s.models = { chat: valid.models.chat };
      expect(problems(s)).toContainEqual({
        path: "models.embedding",
        message: "Choose an embedding model.",
      });
    });

    it.each([
      "",
      "has space",
      "semi;colon",
      "new\nline",
      "x".repeat(101),
      "-leading",
      "a/../b",
      "a//b",
      "trailing:",
      "trailing/",
      "trailing.",
    ])("rejects the unsafe or invalid ollama name %j", (ollama) => {
      const s = clone();
      s.models.chat[0].ollama = ollama;
      expect(problems(s).some((p) => p.path === "models.chat.0.ollama")).toBe(true);
    });

    it("rejects an embedding alias that is also a chat alias", () => {
      const s = clone();
      s.models.embedding.alias = "qwen-1.5b";
      expect(problems(s)).toContainEqual({
        path: "models.embedding.alias",
        message: 'The model alias "qwen-1.5b" is used more than once.',
      });
    });

    it("accepts digest-pinned ollama names", () => {
      const s = clone();
      s.models.chat[0].ollama = "library/qwen2.5@sha256:0123abcd";
      expect(problems(s)).toEqual([]);
    });

    it("accepts typical ollama names", () => {
      const s = clone();
      s.models.chat[0].ollama = "library/qwen2.5:1.5b-instruct-q4_K_M";
      expect(problems(s)).toEqual([]);
    });
  });

  describe("groups", () => {
    it("requires at least one group", () => {
      const s = clone();
      s.groups = [];
      expect(problems(s)).toContainEqual({ path: "groups", message: "Add at least one group." });
    });

    it("rejects duplicate group aliases and points at the second one", () => {
      const s = clone();
      s.groups[1].alias = "hr";
      expect(problems(s)).toContainEqual({
        path: "groups.1.alias",
        message: 'The group alias "hr" is used more than once.',
      });
    });

    it("reserves the alias webui", () => {
      const s = clone();
      s.groups[0].alias = "webui";
      expect(problems(s)).toContainEqual({
        path: "groups.0.alias",
        message:
          'The group alias "webui" is reserved: it is created automatically with access to every model.',
      });
    });

    it("says a model does not exist even when its alias is not a valid alias", () => {
      const s = clone();
      s.groups[0].models = ["Ghost Model"];
      expect(problems(s)).toContainEqual({
        path: "groups.0.models.0",
        message: 'The model "Ghost Model" does not exist. Add it under models first.',
      });
    });

    it("rejects a model that does not exist and names it", () => {
      const s = clone();
      s.groups[0].models = ["qwen-1.5b", "ghost"];
      expect(problems(s)).toContainEqual({
        path: "groups.0.models.1",
        message: 'The model "ghost" does not exist. Add it under models first.',
      });
    });

    it("rejects a group with no models and points at the group's models", () => {
      const s = clone();
      s.groups[1].models = [];
      expect(problems(s)).toContainEqual({
        path: "groups.1.models",
        message: 'The group "it" has no models. Choose at least one.',
      });
    });

    it("rejects the same model twice in one group and points at the second one", () => {
      const s = clone();
      s.groups[0].models = ["qwen-1.5b", "embed", "qwen-1.5b"];
      expect(problems(s)).toContainEqual({
        path: "groups.0.models.2",
        message: 'The model "qwen-1.5b" is listed more than once in the group "hr".',
      });
    });

    it("accepts the same model in two different groups", () => {
      const s = clone();
      s.groups[0].models = ["embed"];
      s.groups[1].models = ["embed"];
      expect(problems(s)).toEqual([]);
    });

    it("only says a missing model does not exist when it is listed twice, not also that it repeats", () => {
      const s = clone();
      s.groups[0].models = ["ghost", "ghost"];
      expect(problems(s).map((p) => p.message)).toEqual([
        'The model "ghost" does not exist. Add it under models first.',
        'The model "ghost" does not exist. Add it under models first.',
      ]);
    });

    it("accepts the embedding alias and every chat alias as group members", () => {
      const s = clone();
      s.groups[0].models = ["qwen-1.5b", "qwen-0.5b", "embed"];
      expect(problems(s)).toEqual([]);
    });
  });

  describe("strictness", () => {
    it("rejects unknown top-level fields", () => {
      expect(settingsSchema.safeParse({ ...clone(), extra: 1 }).success).toBe(false);
    });

    it("rejects unknown fields inside models, chat entries, embedding and groups", () => {
      const a = clone();
      (a.models as Record<string, unknown>).extra = 1;
      const b = clone();
      (b.models.chat[0] as Record<string, unknown>).extra = 1;
      const c = clone();
      (c.models.embedding as Record<string, unknown>).extra = 1;
      const d = clone();
      (d.groups[0] as Record<string, unknown>).extra = 1;
      for (const input of [a, b, c, d]) {
        expect(settingsSchema.safeParse(input).success).toBe(false);
      }
    });

    it("rejects non-objects", () => {
      for (const input of [null, undefined, "x", 1, []]) {
        expect(settingsSchema.safeParse(input).success).toBe(false);
      }
    });
  });

  it("does not stop at the first problem: reports several at once", () => {
    const s = clone();
    s.groups[0].alias = "webui";
    s.groups[1].models = ["ghost"];
    expect(problems(s).length).toBeGreaterThanOrEqual(2);
  });
});

describe("validateGroups (what a groups form shows, from the same rules as the schema)", () => {
  const MODELS = ["qwen-1.5b", "qwen-0.5b", "embed"];

  it("finds nothing wrong with the groups of the contract's example", () => {
    expect(validateGroups(valid.groups, MODELS)).toEqual([]);
  });

  it("asks for at least one group, with the schema's own message", () => {
    expect(validateGroups([], MODELS)).toEqual([{ path: [], message: NO_GROUPS_MESSAGE }]);
    expect(NO_GROUPS_MESSAGE).toBe("Add at least one group.");
  });

  it("points at the alias of a duplicate, the second one", () => {
    const groups = [
      { alias: "hr", models: ["embed"] },
      { alias: "hr", models: ["embed"] },
    ];
    expect(validateGroups(groups, MODELS)).toEqual([
      { path: [1, "alias"], message: 'The group alias "hr" is used more than once.' },
    ]);
  });

  it("reserves webui", () => {
    expect(validateGroups([{ alias: "webui", models: ["embed"] }], MODELS)).toEqual([
      {
        path: [0, "alias"],
        message:
          'The group alias "webui" is reserved: it is created automatically with access to every model.',
      },
    ]);
  });

  it("points at a model that does not exist, by its place in the group", () => {
    expect(validateGroups([{ alias: "hr", models: ["qwen-1.5b", "ghost"] }], MODELS)).toEqual([
      {
        path: [0, "models", 1],
        message: 'The model "ghost" does not exist. Add it under models first.',
      },
    ]);
  });

  it.each([
    ["capital letters", "HR"],
    ["spaces", "human resources"],
    ["a leading dash", "-hr"],
    ["an empty alias", ""],
    ["more than 40 characters", "a".repeat(41)],
  ])(
    "explains an alias with %s in the schema's words, together with the other problems",
    (_name, alias) => {
      const issues = validateGroups(
        [
          { alias, models: ["ghost"] },
          { alias: "webui", models: [] },
        ],
        MODELS,
      );
      expect(issues).toContainEqual({
        path: [0, "alias"],
        message: expect.stringContaining("Use 1 to 40 lowercase letters"),
      });
      // every problem of every group comes back together, not only the first
      expect(issues.some((i) => i.path.join(".") === "0.models.0")).toBe(true);
      expect(issues.some((i) => i.path.join(".") === "1.alias")).toBe(true);
    },
  );

  it("asks for at least one model in a group, at the group's models", () => {
    expect(validateGroups([{ alias: "hr", models: [] }], MODELS)).toEqual([
      { path: [0, "models"], message: 'The group "hr" has no models. Choose at least one.' },
    ]);
  });

  it("points at the second time a model is listed in one group", () => {
    expect(validateGroups([{ alias: "hr", models: ["qwen-1.5b", "qwen-1.5b"] }], MODELS)).toEqual([
      {
        path: [0, "models", 1],
        message: 'The model "qwen-1.5b" is listed more than once in the group "hr".',
      },
    ]);
  });

  describe("agrees with settingsSchema", () => {
    const cases: [string, Settings["groups"]][] = [
      ["a valid set", valid.groups],
      ["no groups", []],
      [
        "a duplicate",
        [
          { alias: "a", models: [] },
          { alias: "a", models: [] },
        ],
      ],
      ["webui", [{ alias: "webui", models: [] }]],
      ["a capital letter", [{ alias: "Hr", models: [] }]],
      ["a ghost model", [{ alias: "hr", models: ["ghost"] }]],
      ["a model alias that is no valid alias", [{ alias: "hr", models: ["Ghost Model"] }]],
      ["a group with no models", [{ alias: "hr", models: [] }]],
      ["a model twice in one group", [{ alias: "hr", models: ["embed", "embed"] }]],
      [
        "a model in two groups",
        [
          { alias: "a", models: ["embed"] },
          { alias: "b", models: ["embed"] },
        ],
      ],
      ["the longest alias", [{ alias: "a".repeat(40), models: ["embed"] }]],
      ["one character too many", [{ alias: "a".repeat(41), models: ["embed"] }]],
      ["a dot and a dash inside", [{ alias: "hr.team-1", models: ["qwen-1.5b"] }]],
    ];

    it.each(cases)("%s", (_name, groups) => {
      const settings = { models: valid.models, groups };
      const parsed = settingsSchema.safeParse(settings);
      const ours = validateGroups(groups, MODELS);

      // accepted by one if and only if accepted by the other
      expect(ours.length === 0).toBe(parsed.success);

      // and every complaint about the groups that the schema has, the form has too
      if (!parsed.success) {
        const form = ours.map((i) => `${i.path.join(".")}|${i.message}`);
        for (const issue of parsed.error.issues.filter((i) => i.path[0] === "groups")) {
          const relative = issue.path.slice(1).join(".");
          expect(form).toContain(`${relative}|${issue.message}`);
        }
      }
    });
  });
});
