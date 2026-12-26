// Test helper (never imported by the renderers, which must not touch a file): reads the shared
// fixtures in the repository's `contract/` folder, which the agent tests read too.
import { readFileSync, readdirSync } from "node:fs";

import { type Settings, settingsSchema } from "@/lib/contracts";

const CONTRACT_DIR = new URL("../../../contract/", import.meta.url);

/** Text of a fixture, by path relative to `contract/`. */
export const readFixture = (path: string) => readFileSync(new URL(path, CONTRACT_DIR), "utf8");
export const readJsonFixture = (path: string): unknown => JSON.parse(readFixture(path));
/** File names in a fixture folder, sorted. */
export const listFixtures = (dir: string) => readdirSync(new URL(dir, CONTRACT_DIR)).sort();

/** The Contract 1 example from issue #2. */
// Validated, so the example can never drift from the contract without a test noticing.
export const example = (): Settings =>
  settingsSchema.parse(readJsonFixture("render/example/settings.json"));
export const goldenGroupsTxt = () => readFixture("render/example/groups.txt");
export const goldenValuesModelsYaml = () => readFixture("render/example/models.values.yaml");

/** Every `render/<case>/` folder: its settings and the exact files they render to. */
export const renderCases = () =>
  listFixtures("render/").map((name) => ({
    name,
    settings: readJsonFixture(`render/${name}/settings.json`),
    groupsTxt: readFixture(`render/${name}/groups.txt`),
    valuesModelsYaml: readFixture(`render/${name}/models.values.yaml`),
  }));
