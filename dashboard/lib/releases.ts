// The release catalog: what changed in each published release, so a client deciding whether to
// update an installation can read it before pressing the button. A versioned list in the
// repository, like the model library (lib/catalog.ts) and the tool catalog: adding a release is one
// entry here, reviewed like any other change.
//
// This list says nothing about which release a machine may install. The release the dashboard
// offers, and the checksum it is verified against, come from PRIVATE_AI_RELEASE_VERSION and
// PRIVATE_AI_RELEASE_SHA256 (lib/install-script/build.ts): one source of truth, the same one
// /install.sh uses. A release missing from this list is still installable; it just has no notes.
//
// Add an entry when a version is tagged, newest first, and write the notes for the person deciding:
// what changes on their machine, not which pull request did it.

export type Release = {
  /** The tag without its "v", as the package is named: `private-ai-<version>.tar.gz`. */
  version: string;
  /** What changed, one short sentence each. Shown as a list under the Update button. */
  notes: string[];
  /**
   * A release that fixes a security problem. Not used yet (#179 leaves the room): it is here so a
   * privilege-escalation fix can be made to stand out rather than queue behind a redesign.
   */
  security?: true;
};

export const RELEASES: Release[] = [
  {
    version: "0.6.0",
    notes: [
      "Pods can reach the hosts their role allows again: each pod now gets the egress proxy settings it needs.",
    ],
  },
  {
    version: "0.5.0",
    notes: [
      "Self-checks cover workspace mode: the pods namespace, the egress proxy and the git relay.",
      "Pods can use their role's repositories through the git relay, which holds the deploy keys.",
    ],
  },
  {
    version: "0.4.0",
    notes: [
      "Workspace mode: an installation can run developers' pods instead of the chat app, and is the default.",
      "Each pod reaches only the hosts its role allows, through the egress proxy.",
      "A pod keeps its SSH host key fingerprint across restarts.",
    ],
  },
  {
    version: "0.3.0",
    notes: [
      "The machine reports where the chat app is reachable, so the dashboard's Open chat link follows it.",
      "Qwen 3.5 9B is the default model; models that did not fit 16 GB were removed from the library.",
    ],
  },
  {
    version: "0.2.0",
    notes: [
      "The model library says which models fit the machine's memory and disk.",
      "Every downloaded component is pinned to an exact version.",
    ],
  },
  {
    version: "0.1.0",
    notes: ["First release: the chat app, its models and the agent, installed by one command."],
  },
];

/**
 * A version we can order: three numbers, and an optional pre-release like `1.0.0-rc.1`. The same
 * strings as the contract's RELEASE_VERSION_PATTERN, with the parts captured so they can be
 * compared; a test keeps the two in step.
 */
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*))?$/;

type Parsed = { numbers: number[]; pre: string[] | null };

function parse(version: string): Parsed | null {
  const match = VERSION.exec(version);
  if (!match) return null;
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] === undefined ? null : match[4].split("."),
  };
}

/** Compares two pre-release parts the way semantic versioning does: numbers below text. */
function comparePre(left: string[], right: string[]): number {
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const a = left[i];
    const b = right[i];
    // A shorter pre-release comes first: `1.0.0-rc` before `1.0.0-rc.1`.
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const numeric = /^\d+$/.test(a) && /^\d+$/.test(b);
    if (numeric) {
      if (Number(a) !== Number(b)) return Number(a) - Number(b);
    } else if (a !== b) {
      if (/^\d+$/.test(a)) return -1;
      if (/^\d+$/.test(b)) return 1;
      return a < b ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Orders two versions: negative when `left` comes first, 0 when they are the same. A version that
 * does not parse sorts before one that does, and two of them compare as text, so a sort never
 * throws. Use isNewer() rather than this to decide anything.
 */
export function compareVersions(left: string, right: string): number {
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return a ? 1 : b ? -1 : left < right ? -1 : left > right ? 1 : 0;
  for (let i = 0; i < 3; i++) {
    if (a.numbers[i] !== b.numbers[i]) return a.numbers[i] - b.numbers[i];
  }
  // A pre-release comes before the release it leads to.
  if (a.pre && !b.pre) return -1;
  if (!a.pre && b.pre) return 1;
  if (a.pre && b.pre) return comparePre(a.pre, b.pre);
  return 0;
}

/**
 * Whether `candidate` is ahead of what the machine runs. `running` is null before any agent has
 * reported one, and is free text from a machine otherwise: anything that is not a version we
 * understand means "no", so a machine is never told it is behind on a guess.
 */
export function isNewer(candidate: string, running: string | null): boolean {
  if (!parse(candidate)) return false;
  if (running === null) return true;
  if (!parse(running)) return false;
  return compareVersions(candidate, running) > 0;
}

/**
 * What the machine would get by updating: every release after `running`, up to and including
 * `offered`, newest first. Empty when the machine is already there or ahead, and empty when
 * `offered` is not in the catalog (we have nothing to say about it, and guessing would be worse
 * than saying nothing). When `running` is unknown, only `offered` is listed.
 */
export function changesBetween(
  running: string | null,
  offered: string,
  catalog: Release[] = RELEASES,
): Release[] {
  const here = catalog.find((release) => release.version === offered);
  if (!here) return [];
  // Without a version we understand from the machine, we do not know how far behind it is:
  // say what the release on offer changes and nothing more, rather than list the whole history.
  if (running === null || !parse(running)) return [here];
  if (!isNewer(offered, running)) return [];
  return catalog.filter(
    (release) =>
      compareVersions(release.version, offered) <= 0 && isNewer(release.version, running),
  );
}
