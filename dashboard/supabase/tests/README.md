# Database tests

```sh
supabase/tests/run.sh
```

Needs Docker and `psql`. It starts a throwaway Postgres (`postgres:15.4`, override with `PG_IMAGE`),
loads `shim.sql` (a minimal stand-in for Supabase's roles and `auth` schema), applies every file in
`../migrations` in order, then runs each `*.test.sql`. Any failed assertion stops the run with a
`FAIL:` message. The container is removed afterwards.

`rls.test.sql` covers: RLS on every table, org A cannot read org B (and the reverse), non-members and
anonymous visitors read nothing, no direct writes by any logged-in role (both by privilege and, as a
second layer, by policy), the token tables are unreadable, the service role still works, and the key
constraints, foreign-key indexes, and that `org_id` can never change.

`installations_list.test.sql` runs the installations list page's two queries, and the one for what needs
attention on each installation (#23), as a user of each of two organizations (no cross-reading). `audit_log.test.sql` checks that the service role can write the row
`writeAudit` builds and that a signed-in user can read the audit log but not add to it.

`enrollment.test.sql` covers the three enrollment functions (who may execute them, an installation and
its token created together or not at all, a token spent once and never when unknown or expired, revoke
scoped to its own organization and spending the unused token). `enrollment_concurrency.test.sh` spends
one token from 8 sessions at once and expects exactly one winner. `enroll_installation.test.sql` covers the agent's first call (who may execute it, token spent, key
created and installation connected together, replay, unknown, expired and revoked tokens, all or
nothing) and `enroll_installation_concurrency.test.sh` enrolls from 8 sessions at once and expects one
winner and one key. `enrollment_revoke_race.test.sh` revokes an installation while the real
`enroll_installation()` is half way through and expects no live key to be left. `*.test.sh` files are run by `run.sh`
too, after the SQL tests.

`archive_installation.test.sql` covers archiving a revoked installation and restoring it (#14): who may
execute the two functions and which users they obey, an installation that is not revoked refused (by the
function and by the table), one audit entry per change and none for a refusal or a repeat, the
installation's unused connect links ended, its settings versions and audit entries untouched and still
readable by members, and a restored installation still revoked.

`record_agent_status.test.sql` covers an agent's report (who may execute it, the installation updated
from the report, an applied version that does not exist for that installation refused with nothing
written, only the newest reports kept and only for its own installation) and
`record_agent_status_concurrency.test.sh` sends 80 reports for one installation from 8 sessions at once
and expects them all accepted and exactly the limit kept.

The model library is not in the database: it is `lib/catalog.ts` (the `model_catalog` table was dropped in
#130).

`save_settings_version.test.sql` covers a new settings version (who may execute it, numbering per
installation from 1, a stale base version answered as a conflict, identical settings refused, an
installation of another organization or an unknown one refused, and nothing written in any refusal)
and `save_settings_version_concurrency.test.sh` saves 80 times from 8 sessions that retry on conflicts
and expects 80 distinct versions with no gaps, then sends 8 identical saves on one base version and
expects 1 winner and 7 conflicts.

`installation_release.test.sql` covers the release columns an installation gained with the Update
button (#179, ADR 9): the running release stored from a report and left alone by one that carries
none, and the target release, which is only ever a version, its checksum and the time together —
one without the others, a version that is not a version, or a checksum that is not 64 lowercase hex
characters is refused by the database.

`machine_keys.test.sql` covers the machine keys an agent reports (#286, ADR 16), one row per key: a
new key stored as pending with one audit entry whose actor is the machine, the same key reported again
only moving when it was last reported (no new entry), a second key kept pending next to the confirmed
one and not lost when the first is reported again, a report without a key or a refused report leaving
them alone, and only keys of the right shape stored; `confirm_machine_key` (only a pending key, which
supersedes the key confirmed before: never two confirmed) and `dismiss_machine_key` (only a pending
key, for good), who may execute them, at most 20 pending keys stored and logged, and members reading
only their own installations' keys.

`sealed_secrets.test.sql` covers secrets sealed in the browser to the machine key (#287, ADR 16):
`save_sealed_secret` storing a version only when it is the stored one plus one (two admins saving at
once: the second refused), only when sealed to the confirmed machine key and while no key waits for a
decision, and only ciphertext of age's armor shape; `remove_sealed_secret` dropping the ciphertext and
keeping the version, so the next save continues it; who may execute them; `record_agent_status` storing
the reported `secrets` with when, and leaving them alone for a report without; and members reading their
own installations' secrets, never the ciphertext.

`application_secrets.test.sql` covers application secrets sealed in the browser (#301, ADR 17 §7):
stored like the provider key with their sealed list of bound hosts in place of one destination, replaced
at the next version and keeping it after a removal; bound hosts that break the `egressHosts` rule, are
not sorted, name a host twice or number more than 10 refused, as are an application secret with a
destination, a provider key with bound hosts, a name no environment variable has and a kind nobody
seals; and members reading the bound hosts.

`application_secret_use.test.sql` covers each application secret's last use by pod (#302): the latest
`last_used` the agent reported kept per installation, secret and pod, never moved back by an older one
nor lost when a restarted broker counts from zero, a pod whose placeholder was only refused not kept,
and members reading their own installations' rows only.

`blocked_hosts.test.sql` covers the hosts the egress proxy refused each pod (#315): the list the agent
reported kept with the installation, left alone by a report without one and replaced by the next, one
that is not a list refused; `dismiss_blocked_host` keeping a host dismissed per role with who did it,
only ever moving forward, refusing a host or a role of the wrong shape, and executable by the service
role only; members reading their own installations' dismissals and blocked hosts only.
