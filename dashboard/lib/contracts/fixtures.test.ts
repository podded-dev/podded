// The shared fixtures in `contract/` against the zod schemas. The agent and the mock agent test
// against the same files, so a schema change that breaks them is caught here first.
import { describe, expect, it } from "vitest";
import type { ZodType } from "zod";

import { listFixtures, readJsonFixture } from "@/lib/render/golden.test-helper";

import {
  credentialsResponseSchema,
  enrollRequestSchema,
  enrollResponseSchema,
  previewsResponseSchema,
  releaseResponseSchema,
  sealedEnvelopeSchema,
  secretsResponseSchema,
  settingsResponseSchema,
  statusRequestSchema,
} from "./agent-api";
import { settingsSchema } from "./settings";

describe("settings fixtures", () => {
  it.each(listFixtures("settings/valid/"))("accepts valid/%s", (file) => {
    expect(settingsSchema.safeParse(readJsonFixture(`settings/valid/${file}`)).success).toBe(true);
  });

  it.each(listFixtures("settings/invalid/"))("rejects invalid/%s", (file) => {
    expect(settingsSchema.safeParse(readJsonFixture(`settings/invalid/${file}`)).success).toBe(
      false,
    );
  });

  it("keeps one Contract 1 example: valid/example.json is the render/example input", () => {
    expect(readJsonFixture("settings/valid/example.json")).toEqual(
      readJsonFixture("render/example/settings.json"),
    );
  });

  it.each(listFixtures("render/"))("render/%s starts from valid settings", (name) => {
    expect(settingsSchema.safeParse(readJsonFixture(`render/${name}/settings.json`)).success).toBe(
      true,
    );
  });
});

// A fixture belongs to the schema its name starts with.
const apiSchemas: [prefix: string, schema: ZodType][] = [
  ["credentials-response", credentialsResponseSchema],
  ["enroll-request", enrollRequestSchema],
  ["enroll-response", enrollResponseSchema],
  ["previews-response", previewsResponseSchema],
  ["release-response", releaseResponseSchema],
  ["sealed-envelope", sealedEnvelopeSchema],
  ["secrets-response", secretsResponseSchema],
  ["settings-response", settingsResponseSchema],
  ["status-request", statusRequestSchema],
];

describe("Contract 2 fixtures", () => {
  const files = listFixtures("api/").filter((f) => f.endsWith(".json"));

  it.each(files)("api/%s is accepted or refused as its name says", (file) => {
    const invalid = file.startsWith("invalid-");
    const name = invalid ? file.slice("invalid-".length) : file;
    const entry = apiSchemas.find(([prefix]) => name.startsWith(prefix));
    expect(entry, `no schema for ${file}`).toBeDefined();
    expect(entry![1].safeParse(readJsonFixture(`api/${file}`)).success).toBe(!invalid);
  });

  it("covers every schema with at least one valid sample", () => {
    for (const [prefix] of apiSchemas) {
      expect(files.some((f) => f.startsWith(prefix))).toBe(true);
    }
  });
});
