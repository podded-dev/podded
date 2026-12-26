import { z } from "zod";

/** Group alias that the installer creates itself, with access to every model. */
export const RESERVED_GROUP_ALIAS = "webui";

const ALIAS_PATTERN = /^[a-z0-9][a-z0-9.-]{0,39}$/;
// Ollama names go into generated files, so keep them to a small set of characters: no path tricks
// ("..", "//") and no separator at either end. The renderer must still quote them in YAML.
const OLLAMA_NAME_PATTERN =
  /^(?!.*(?:\.\.|\/\/))[A-Za-z0-9](?:[A-Za-z0-9._:/@-]{0,98}[A-Za-z0-9])?$/;

export const aliasSchema = z
  .string()
  .regex(
    ALIAS_PATTERN,
    "Use 1 to 40 lowercase letters, digits, dots and dashes, starting with a letter or digit.",
  );

export const ollamaNameSchema = z
  .string()
  .regex(
    OLLAMA_NAME_PATTERN,
    "Enter the Ollama model name (for example qwen2.5:1.5b) using letters, digits and . _ : / @ - only.",
  );

const modelShape = {
  alias: aliasSchema,
  ollama: ollamaNameSchema,
};

const modelSchema = z.strictObject(modelShape);

// Same shape, but a missing value gets a message a form can show as is.
const embeddingSchema = z.strictObject(modelShape, {
  error: (issue) => (issue.code === "invalid_type" ? "Choose an embedding model." : undefined),
});

export const NO_GROUPS_MESSAGE = "Add at least one group.";

const groupSchema = z.strictObject({
  alias: aliasSchema,
  // Plain strings: whether each one names a real model is checked below, with a clearer message.
  models: z.array(z.string()),
});

const modelsSchema = z.strictObject({
  chat: z.array(modelSchema).min(1, "Add at least one chat model."),
  embedding: embeddingSchema,
});

/** Contract 1: what a client chooses. */
export const settingsSchema = z
  .strictObject({
    models: modelsSchema,
    groups: z.array(groupSchema).min(1, NO_GROUPS_MESSAGE),
  })
  .superRefine((settings, ctx) => {
    const modelAliases = new Set<string>([
      ...settings.models.chat.map((m) => m.alias),
      settings.models.embedding.alias,
    ]);

    // Contract 1 only says chat aliases are unique, but a group member must name exactly one model.
    if (settings.models.chat.some((m) => m.alias === settings.models.embedding.alias)) {
      ctx.addIssue({
        code: "custom",
        path: ["models", "embedding", "alias"],
        message: `The model alias "${settings.models.embedding.alias}" is used more than once.`,
      });
    }

    const seenChat = new Set<string>();
    settings.models.chat.forEach((model, index) => {
      if (seenChat.has(model.alias)) {
        ctx.addIssue({
          code: "custom",
          path: ["models", "chat", index, "alias"],
          message: `The model alias "${model.alias}" is used more than once.`,
        });
      }
      seenChat.add(model.alias);
    });

    for (const issue of groupRuleIssues(settings.groups, modelAliases)) {
      ctx.addIssue({ code: "custom", path: ["groups", ...issue.path], message: issue.message });
    }
  });

/** A problem with the groups: where it is (relative to the groups list) and what to tell the person. */
export type GroupIssue = { path: (string | number)[]; message: string };

/**
 * The rules of Contract 1 that look at the groups as a whole: aliases are unique, `webui` is
 * reserved, every model named in a group exists, a group has at least one model, and a model is
 * listed once per group. The schema above and the groups form both use
 * this, so the form can never accept or refuse something the schema does not.
 */
function groupRuleIssues(
  groups: readonly Group[],
  modelAliases: ReadonlySet<string>,
): GroupIssue[] {
  const issues: GroupIssue[] = [];
  const seenGroups = new Set<string>();

  groups.forEach((group, index) => {
    if (group.alias === RESERVED_GROUP_ALIAS) {
      issues.push({
        path: [index, "alias"],
        message: `The group alias "${RESERVED_GROUP_ALIAS}" is reserved: it is created automatically with access to every model.`,
      });
    } else if (seenGroups.has(group.alias)) {
      issues.push({
        path: [index, "alias"],
        message: `The group alias "${group.alias}" is used more than once.`,
      });
    }
    seenGroups.add(group.alias);

    // Each line of the installer's groups.txt is "alias models": a group with no models would get a
    // key that opens nothing.
    if (group.models.length === 0) {
      issues.push({
        path: [index, "models"],
        message: `The group "${group.alias}" has no models. Choose at least one.`,
      });
    }

    const seenModels = new Set<string>();
    group.models.forEach((alias, modelIndex) => {
      if (!modelAliases.has(alias)) {
        issues.push({
          path: [index, "models", modelIndex],
          message: `The model "${alias}" does not exist. Add it under models first.`,
        });
      } else if (seenModels.has(alias)) {
        issues.push({
          path: [index, "models", modelIndex],
          message: `The model "${alias}" is listed more than once in the group "${group.alias}".`,
        });
      }
      seenModels.add(alias);
    });
  });
  return issues;
}

/**
 * Everything wrong with a list of groups, for a form to show next to the fields: no groups at all,
 * an alias that does not match the alias format, and the rules above. These are the same problems,
 * in the same words and the same order, that settingsSchema reports about the groups (a test keeps
 * the two in step), as a list a form can place next to each field.
 *
 * `modelAliases` are the aliases of the chat models and the embedding model.
 */
export function validateGroups(
  groups: readonly Group[],
  modelAliases: Iterable<string>,
): GroupIssue[] {
  const issues: GroupIssue[] = [];
  if (groups.length === 0) issues.push({ path: [], message: NO_GROUPS_MESSAGE });

  groups.forEach((group, index) => {
    const alias = aliasSchema.safeParse(group.alias);
    if (!alias.success) {
      for (const issue of alias.error.issues) {
        issues.push({ path: [index, "alias"], message: issue.message });
      }
    }
  });

  return [...issues, ...groupRuleIssues(groups, new Set(modelAliases))];
}

export type Settings = z.infer<typeof settingsSchema>;
export type ChatModel = Settings["models"]["chat"][number];
export type Group = Settings["groups"][number];
