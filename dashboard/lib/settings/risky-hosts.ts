import type { Role } from "@/lib/contracts";

const PUSH_CODE =
  "anyone can create an account there and push code to it, so a pod could send your code to a repository outside your company";
const publish = (how: string) =>
  `anyone can publish a package there (${how}), so a pod could publish your code for everyone to download`;
const PASTE =
  "a paste site: anyone can post text there, so a pod could post your code for anyone with the link";
const FILE_SHARE =
  "a file sharing site: anyone can upload a file there, so a pod could share your code with anyone with the link";

/**
 * Hosts anyone can write to (#304, #269 item 3), each with why allowing it is risky: a pod could
 * send data out through any account there, and the egress proxy, which never decrypts HTTPS, cannot
 * tell your account from another. Hosts are exact, like the egress allowlist.
 */
export const RISKY_HOSTS: ReadonlyMap<string, string> = new Map([
  ["github.com", PUSH_CODE],
  [
    "api.github.com",
    "anyone with a GitHub account can create repositories, gists and issues through it, so a pod could send your code outside your company",
  ],
  [
    "uploads.github.com",
    "anyone with a GitHub account can upload release files through it, so a pod could send your code outside your company",
  ],
  [
    "gist.github.com",
    "anyone with a GitHub account can post a gist there, so a pod could publish your code",
  ],
  ["gitlab.com", PUSH_CODE],
  ["bitbucket.org", PUSH_CODE],
  ["registry.npmjs.org", publish("npm publish")],
  ["upload.pypi.org", publish("twine upload")],
  ["crates.io", publish("cargo publish")],
  ["rubygems.org", publish("gem push")],
  [
    "registry-1.docker.io",
    "anyone can push an image there (docker push), so a pod could publish your code inside one",
  ],
  [
    "ghcr.io",
    "anyone with a GitHub account can push an image there, so a pod could publish your code inside one",
  ],
  ["pastebin.com", PASTE],
  ["dpaste.org", PASTE],
  ["paste.rs", PASTE],
  ["transfer.sh", FILE_SHARE],
  ["0x0.st", FILE_SHARE],
]);

export type RiskyHost = { role: string; host: string; reason: string };

/**
 * The hosts anyone can write to that `after` allows a role and `before` did not, for a warning
 * before saving: the admin can still save. A role renamed from `renamed.from` to `renamed.to` keeps
 * the hosts it had, so they do not warn again.
 */
export function riskyHostsAdded(
  before: readonly Role[],
  after: readonly Role[],
  renamed: { from: string; to: string } | null = null,
): RiskyHost[] {
  const had = new Map(
    before.map((role) => [
      renamed && role.alias === renamed.from ? renamed.to : role.alias,
      role.egressHosts,
    ]),
  );
  return after.flatMap((role) =>
    role.egressHosts.flatMap((host) => {
      const reason = RISKY_HOSTS.get(host);
      return reason && !had.get(role.alias)?.includes(host)
        ? [{ role: role.alias, host, reason }]
        : [];
    }),
  );
}

/** What the review step says about one of riskyHostsAdded's hosts. */
export const describeRiskyHost = ({ role, host, reason }: RiskyHost) =>
  `The role "${role}" now allows ${host}: ${reason}.`;
