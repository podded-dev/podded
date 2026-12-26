# 16. Installation secrets sealed in the browser to the machine's own key

Status: accepted (ticket #286, part of #267). Built in steps: #286 the machine key and its
confirmation; #287 the provider key sealed in the browser and delivered; #288 the key tested on the
machine; #289 a secret set on the machine; #290 `CREDENTIAL_KEYS` removed.

## Context

ADR 11 §3 seals the client's provider key with `CREDENTIAL_KEYS`, which the dashboard holds, so the
dashboard can open it: whoever gets the database **and** the dashboard's environment gets every
client's provider key. Deploy keys already avoid this: they are made on the machine and only their
public half leaves it (ADR 8). Secrets entered in the dashboard should get the same guarantee:

> Podded stores your secrets, but cannot read them, and cannot send them anywhere else.

ADR 11 §4 planned for it ("the delivery can later become client-side encryption, the browser sealing
it to the installation's public key, as GitHub does for Actions secrets"). This is the base every later
secret uses (application secrets #283, the GitHub token #253), so it lands before more secrets are
added, and before Podded holds its first clients' real keys. It changes #257: the provider key is
tested on the machine, since the dashboard can no longer read it.

## Decision

1. **age, not our own cryptography.** Secrets are encrypted with [age](https://age-encryption.org)
   X25519 recipients: authenticated encryption (a changed ciphertext does not open), a maintained tool
   on the machine (Ubuntu's `age` package, in `universe`: 1.1.1 on 24.04, which `install.sh` installed
   on a stock `ubuntu:24.04` image; the clean-VM run checks it on a server) and
   an official TypeScript implementation for the browser (`age-encryption`). No homemade cryptography,
   and no new library for the agent, which uses the Python standard library and system tools.
2. **One installation is one machine, and the machine has its own key.** The agent makes an age key
   pair with `age-keygen` the first time it runs (`machine-key`, which `install.sh` runs to print the
   fingerprint, does the same) and keeps the private half in `/etc/private-ai/machine.key`, `0600`,
   root only, next to the agent key (`agent/machine_key.py`). The agent's code never reads it:
   `age-keygen -o` writes it and `age-keygen -y` derives the public half from it, and decrypting will
   be `age -d -i <file>`. It is never sent anywhere and never logged.
   - **Never replaced.** A new key means every secret sealed to the old one must be entered again, so a
     restart or an update keeps it. It is made under a temporary name and linked to its final name only
     if that name is still free: two processes making it at once keep one, and a half-written file never
     gets the name. A key file that cannot be read is kept as it is and reported as missing, never
     replaced: someone has to look at it. A group or world permission on it is taken off.
   - **The agent copes without it.** When `age` is missing or the key cannot be read (say `age` was
     removed later), the agent logs it once, sends its reports without `machine_key` and keeps doing
     everything else; the page says that the machine's last report carried no key.
   - **Lost with the machine.** `uninstall.sh` removes `/etc/private-ai`, so a reinstalled machine has a
     new key, and its secrets are entered again. Whether machine backups keep it is #115's decision.
   - **Workspace mode only, for now.** The secrets it protects (the gateway's provider key, application
     secrets) are workspace mode's. `install.sh` installs `age` in workspace mode, the agent reports the
     key only there, and the Keys & access page (workspace mode) shows it. A chat machine gets its key the
     same way when it first needs a secret.
3. **Reported with a fingerprint a person can compare.** Contract 2's status report carries
   `machine_key: {recipient, fingerprint}`, optional so older agents keep working. The fingerprint is the
   first 32 hex characters (128 bits) of the SHA-256 of the recipient's text, in 8 groups of 4
   (`1621 f426 e5da ea78 8939 9243 1d76 9033`). Short enough to compare group by group; a key of an
   attacker's choosing with the same fingerprint needs a second preimage of 128 bits; computed the same
   way by Python's `hashlib`, Node and WebCrypto, from the text everyone already has, so nobody decodes
   bech32. The dashboard refuses (`400`) a report whose fingerprint is not its recipient's. The
   `machine-key` command prints the fingerprint and the recipient again, and `install.sh` ends with the
   fingerprint.
4. **An administrator confirms the key once.** The dashboard keeps every distinct key the machine
   reported (`machine_keys`: one row per key, when it was first and last reported). The Keys & access
   page shows each key waiting for a decision, its fingerprint and how to compare it with the machine's
   (the `machine-key` command, or the end of the install output). An owner or admin **confirms** it,
   which replaces the key confirmed before, or **dismisses** it as not this machine's key. Either names
   the key that was shown, and is refused once that key no longer waits for a decision. A dismissal is
   final: a real key dismissed by mistake comes back by adding the machine again as a new installation.
   Who and when are stored, and the audit log records both. **The browser encrypts only to the confirmed
   key.**
   - **A different key reported later is pending until an admin acts.** It is never treated as confirmed,
     and it does not disappear when the machine reports the confirmed key again: only a confirmation or
     a dismissal ends it. It happens when the machine was reinstalled, when its key file was lost, or
     when someone with a stolen agent key reports a key of their own (anyone holding the agent key can
     send reports). The page says so, and what to check before confirming: the machine prints the new
     fingerprint, and someone knows why it changed. Nothing is encrypted to a pending key, and every
     stored secret shows "enter again" (#287).
   - **Two keys reported one after the other mean a stolen agent key.** A reinstalled machine stops
     reporting its old key; when the old key is reported again after the new one appeared, two machines
     hold the agent key, which is almost certain proof that it was stolen. The page says so and points
     to revoking the installation's access and adding the machine again as a new installation (a revoked
     agent key never works again).
   - **One audit entry per new key, the machine as its actor**, never one per report: with a stolen agent
     key both machines report every 30 to 60 seconds, and a log of every report would bury the signal.
     At most 20 keys wait for a decision per installation: a stolen agent key could otherwise fill the
     table and the log with made-up keys, and further new keys are not kept until an admin decides.
   - An agent from before this ADR reports no key: the page says to update the machine.
5. **A sealed envelope.** The browser encrypts, with `age-encryption`, a small JSON envelope to the
   confirmed key: `{ v, installation, kind, name, destination, value, version }`.
   - `kind`: `provider_key` first; `application_secret` (#283) and others later. `name` tells two
     secrets of one kind apart.
   - `destination`: where the value may be sent; for the provider key, the host of the gateway's
     `baseUrl`. Sealed with the value, so the dashboard cannot change it.
   - `version`: the secret's version (§9). Not a time: a browser whose clock runs behind would get a
     newer key refused.
   age authenticates the whole envelope, so a changed one does not open. The server action receives
   ciphertext only, never the value.
6. **Stored as ciphertext.** The dashboard stores the ciphertext, the fingerprint of the key it was
   sealed to, and the non-secret metadata it shows (kind, name, destination, version, when). It keeps
   knowing that a key is saved, never the key.
7. **Delivered on a new endpoint; the old one frozen.** The hosted dashboard is deployed first and
   machines update when an admin chooses, so a newer dashboard talks to older agents for weeks.
   - `GET /api/agent/secrets` answers `200` with the list of sealed secrets, `{kind, name, fingerprint,
     ciphertext}` each, and an empty list when there is none. Each agent version reads one answer only.
   - `GET /api/agent/credentials` answers as today while values sealed with `CREDENTIAL_KEYS` exist.
     After the migration it answers **`404`, never `204`**: today's agent reads `204` as "the key was
     taken back" and would delete the key it still uses, and reads `404` as "keep what you have".
   - The new agent asks only `GET /api/agent/secrets`, and **unknown is not none** (ADR 11 §10, as for
     the previews): a `404` (an older dashboard), a `500`, a failed request or an answer it cannot read
     keeps what it has. Only a `200` whose list no longer has a secret removes it.
   - Not a new field next to the old one: the old answer is strict, and its `204` means "no key", which
     is wrong as soon as a sealed key exists.
   - The agent decrypts each with `age -d -i /etc/private-ai/machine.key`, the ciphertext on stdin and
     the envelope on stdout (never a secret in a command's arguments), and uses it only when the
     envelope's installation, kind and name are the ones it was delivered as.
8. **The destination is enforced on the machine.** The provider key is given to the gateway only
   while the settings' `baseUrl` host equals the sealed `destination`. When the settings point
   elsewhere, the key is not applied and the status report says "destination changed: enter the key
   again". Changing the gateway's address in the settings never sends the key to the new host.
9. **A version sealed inside the envelope, not a time the dashboard assigns.** A version the dashboard
   assigned after sealing protects nothing: it is outside the encryption, and a compromised dashboard
   could lie about it.
   - The dashboard gives the browser the secret's current version, and the browser seals that version
     plus one. The dashboard stores the envelope only if its version is exactly the stored one plus
     one; when two admins save at once, the second gets "changed meanwhile, try again".
   - The agent applies a higher version, ignores the same one, and refuses and reports a lower one, so
     an old value cannot be served back.
   - The agent keeps the highest version it applied per secret in a file in `/etc/private-ai/`, root
     only: the number, never the value. Otherwise a restart forgets it, and an old key could be served
     back.
   - The counter is never reset, not even after a removal (§12).
   - A compromised dashboard could still give a low current version so that the new key is refused.
     That only blocks the key, never leaks it; a compromised dashboard can already block a key by
     removing it.
10. **Tested on the machine.** After applying a new provider key, the agent calls the provider's
    `/models` with it and reports `valid`, `refused` (with the provider's error code, never its body)
    or `unreachable`; the Keys & access page shows it on the provider key's line. This replaces #257's
    test in the dashboard, which this ADR makes impossible.
11. **Or set on the machine, and the machine wins.** The machine's key is public, so a compromised
    dashboard can seal a value of its own and replace a key. For the most demanding clients a secret can
    be set on the machine instead: `secret set <kind> <name> --destination <host>` reads it on stdin,
    like `git-key add` and `tunnel set-token`, and it never passes through a browser or the dashboard.
    - When the same kind and name are set in both places, the machine's value is used and the
      dashboard's is ignored.
    - The agent reports where each secret came from (`machine` or `dashboard`); the page shows "set on
      the machine" and offers no replace or remove for it.
    - `secret remove <kind> <name>` on the machine takes it off; the dashboard's value then applies
      again, if there is one.
12. **Removing a key takes it off straight away**, as a `204` does today. At the next poll (30 to 60
    seconds) the agent deletes the key from the gateway and restarts it, which then offers no model; the
    page shows "removed" once the machine reports it. Only a `200` whose list no longer has the key
    removes it (§7). Removing a key in the dashboard never removes one set on the machine. The agent
    keeps the version number, so a removed key cannot be served back later. The page says that removing
    the key from Podded does not revoke it at the provider: if it leaked, revoke it there.
13. **Migration without a transition path.** No client holds a real key yet. After the release the
    Keys & access page asks for the provider key again, sealed the new way. On a machine that already
    holds a key the order is: update the machine, confirm its key, enter the key again; the gateway has
    no key for those few minutes. Then the values sealed with `CREDENTIAL_KEYS` are deleted,
    `GET /api/agent/credentials` answers `404` (§7), and `CREDENTIAL_KEYS` is removed from the
    dashboard (it is used for nothing else), from `dashboard.env` and from `dashboard/docs/deploy.md`.
14. **Details settled when building it (#287).** The contract is in `contract/README.md`, "Contract 2:
    `GET /api/agent/secrets`, and the sealed envelope".
    - **The machine learns its installation from the dashboard once.** The agent did not keep its
      installation id, so the answer carries `installation_id`. `enroll` now writes it to
      `/etc/private-ai/installation-id`; a machine enrolled before pins the first one it is told. A
      different one later is refused (the agent keeps what it has), so a dashboard cannot pass off one
      installation's envelopes as another's to the same machine key.
    - **The ciphertext is age's ASCII armor**, what `age -d` reads as it is. The provider key is
      `{kind: "provider_key", name: "gateway"}`. A kind the agent does not know is ignored, so a later
      dashboard can add kinds (#283) without older agents refusing the whole answer.
    - **The browser works out the fingerprint itself**, from the recipient it seals to, and shows that
      one: a fingerprint read from the database could be anyone's, which is the "writing to it" case
      below. The fingerprint it last sealed to is kept per installation in the browser's storage, and a
      change must be checked against the machine (a checkbox) before anything is sealed. Storage that is
      blocked or cleared only means not asking.
    - **A removed secret keeps its row, version and fingerprint, without its ciphertext**, so the next one
      continues the versions. The agent's version file (`/etc/private-ai/secret-versions.json`) marks a
      removal too: the same version served again after it is refused, like an older one. It names the
      installation its versions are for: a machine enrolled again as a new installation (the way back
      from a stolen agent key, §4) starts them again, rather than refusing the new installation's first
      keys as older, and never keeps a key given for the installation before.
    - **Keeping what the gateway has never sends it elsewhere.** "Unknown is not none" keeps the key
      the gateway holds while the list cannot be read or an entry cannot be used, but the settings may
      move the gateway meanwhile. The version file also keeps the host each key was given for, and a
      key kept for another host than the settings' is taken off.
    - **Removing also deletes the value sealed with `CREDENTIAL_KEYS`**, so an older agent takes the key
      off too (its `GET /api/agent/credentials` then answers `204`). Saving a sealed key leaves that value
      alone, so an older agent keeps working until the machine is updated.
    - Members read every column of `sealed_secrets` but the ciphertext. What the agent reports is kept
      on the installation (`secrets`, with when), and a state without a version counts only when it was
      reported after the key was saved.
15. **Details settled when building the key test (#288).** The contract is in `contract/README.md`,
    "Contract 2: `secrets` in the status report".
    - **What is asked, and how.** `GET {baseUrl}/models` with the key as a bearer token, by the agent
      itself (`agent/gateway.py`, `try_provider_key`), right after the gateway was given the key: only
      a key the machine applied, so only at its sealed destination. The model list is what every
      OpenAI-compatible provider answers, and asks the provider for nothing that costs. **No redirect
      is followed**: urllib's would carry the `Authorization` header to whatever address it names, and
      the key goes nowhere but its destination. A redirect is reported as the refusal it is.
    - **Reported on the secret's own entry**, as an optional `test` next to `state: "applied"`, so it
      carries the version it was tested in and the dashboard shows it only for the key it stores.
    - **What is kept of an answer:** its HTTP status, and the provider's error code (`error.code` of an
      OpenAI-compatible answer) when it is an identifier and does not hold the key. Nothing else: the
      answer is the provider's text, and may quote what was sent.
    - **Once per key, version and address**, remembered in memory as a digest of the three (never the
      key), so a new key, the same key entered again (a new version, whose line the page shows), a new
      address at the same host or a restart tests it again. An answer that says nothing of the key
      (`unreachable`, `429`, `5xx`; `gateway.conclusive`) is asked again 10 minutes later rather than
      left on the page until the key is entered again: a network blip or a provider's outage is not
      the key's fault, and a request that never reached the provider costs it nothing.
    - **Telling, not deciding.** A refused key stays with the gateway: the page says what to check and
      an admin decides. Taking it off would turn a provider's mistake (or a wrong address) into an
      outage nobody chose.
    - The test runs inside the poll, after the gateway's key and before the report, so the report that
      says `applied` already carries the result. It has the 15-second timeout of the agent's calls to
      the gateway, and runs at most once per key and address, or per 10 minutes while the provider does
      not answer.
16. **Details settled when building §11 (#289).** The contract is in `contract/README.md`, "Contract 2:
    `secrets` in the status report".
    - **Kept as a file of its own per secret**, `/etc/private-ai/machine-secrets/<kind>/<name>.json`
      (folders `0700`, file `0600`, written whole or not at all), holding the value and its destination.
      In plain text, like the agent key next to it: sealing it to the machine key, whose private half
      sits in the same folder, would protect nothing. One file per secret, so `secret set` and `remove`
      never rewrite another's, and the agent reads only the one it uses, on every poll.
    - **Read on stdin, not echoed on a terminal** (`getpass`), piped as it is otherwise; the arguments
      are checked first, so nobody types a key that is then refused. `secret set` takes only the kinds
      and names the agent uses (`provider_key gateway` today), and a destination that is a host only,
      as the browser seals it. A kind and a name are words, never a path, for `remove` too: run by
      root, `remove provider_key ../../secret-versions` would otherwise delete the versions file.
    - **The machine wins before anything from the dashboard is opened.** The dashboard's entry is not
      decrypted while one is set on the machine; its removal is still recorded in the versions file, so
      that version cannot be served back once the machine's is removed. A secret set on the machine
      for another host gives the gateway no key: the dashboard's does not take its place.
    - **A value taken off the machine is never kept.** "Unknown is not none" keeps what the gateway has
      while the dashboard's answer is unknown, but after `secret remove` what it has is the machine's,
      taken off on purpose. So the versions file names the secrets whose value came from the machine
      (`"machine": [...]`), whatever installation the machine is; such a value is not kept, and the
      gateway has no key until the dashboard's is listed and usable. A secret leaves that list once the
      dashboard's value is given instead, or the dashboard's list has none to give, and the list is
      written only while it holds one: the file of a machine that never set a secret, or no longer
      has one, is still the one an agent from #287 reads. Rolled back to such an agent while the list
      holds one, the agent refuses the file and the gateway keeps what it has until it is updated
      again.
    - **`source` in the report is optional**, so an agent from #287 keeps working; one from #289 sends it
      on every entry. A secret set on the machine has no envelope, so no version, and is only `applied` or
      `destination_changed`. It is reported even before the dashboard's list was read. Once applied it
      is tested at the provider like the dashboard's (§15); with no version, setting another key is
      what tests it again.
    - **The dashboard refuses a save, never a removal.** While the machine reports the key set there,
      the page offers no form and the server action refuses to save one: it would not be used. That
      changes nothing the machine does, which ignores the dashboard's anyway. Removing the key saved in
      the dashboard stays possible ("Remove the key saved here"): it never touches the machine's
      (§12), and otherwise a client who no longer wants that copy would have to run `secret remove`
      first, which puts the copy back on the gateway. The page says which saved version is ignored,
      and that it applies again after `secret remove` unless it is removed too. `secret list` shows
      both, from the machine's files and the versions file.

## What it protects, and what it does not

"Confirmed" is a record in the dashboard's database, so what a breach of the dashboard yields depends on
how far it goes:

- **Reading the database** (a leak of it, its backups or the dashboard's environment): protected. Nothing
  stored can be opened.
- **Writing to it:** whoever can write can mark a key of their own as confirmed, and the browser would
  seal the next secret to them, unless the admin checks the fingerprint on the form. So the form that
  seals a secret shows the fingerprint of the key it seals to, which the machine prints too, and the
  browser remembers, per installation, the fingerprint it last sealed to and asks the admin to confirm
  again when it changes (#287). That matters most for application secrets (#283), which the same admin
  adds often from the same browser.
- **Serving the page's code:** reads whatever the admin types, before it is encrypted (GitHub has the
  same limit).

For a client who does not accept the last two, the answer is setting secrets on the machine (§11, #289):
they never pass through a browser or the dashboard.

- **Also protects against:** a dashboard that changes a secret's destination in the settings (the
  destination is sealed with the value, §8); a public key slipped in on the machine's side, by a report
  sent with a stolen agent key (a key nobody confirmed is pending, nothing is sealed to it, and two keys
  reported one after the other are flagged, §4).
- **Does not protect against** root on the machine, which holds the private key:
  the machine is where secrets are used. Nor a compromised dashboard **replacing** a secret with a value
  of its own: the machine's key is public, so anyone can seal to it. It cannot read the client's value,
  but it could swap it, for example for a provider account it controls; a secret set on the machine
  cannot be replaced from the dashboard (§11).
- **Still decided by the dashboard:** which roles and pods get a secret. A compromised dashboard could
  let a pod it created use a secret towards its sealed destination; it could never read it or send it
  elsewhere.

## Consequences

- The dashboard can no longer test or show a secret: what the client sees about it (saved, tested,
  destination changed, set on the machine) comes from the machine's reports.
- A reinstalled machine, or one whose `/etc/private-ai` was lost, needs its key confirmed again and its
  secrets entered again. The page explains why a key changes, because a changed key is also what a
  stolen agent key looks like.
- `age` is a requirement in workspace mode, installed by `install.sh` from Ubuntu's `universe`
  (enabled on Ubuntu's server images): `apt-get -o DPkg::Lock::Timeout=300 install -y
  --no-install-recommends age`, waiting for the apt lock that unattended upgrades often hold right after
  a server boots. It is the first package `install.sh` installs. Stopping with the package name instead,
  as for `ssh-keygen`, would make every installed machine's next update fail until someone installed
  `age` by hand; installing it, a failed install stops with the fix named (enable `universe`, reach the
  Ubuntu mirrors), and a failed update keeps the release the machine runs while it is retried. The
  agent's CI installs `age` too, so the machine key's tests also run against the real `age-keygen`.
- The release build refuses a package holding an age identity (`AGE-SECRET-KEY-1`), as it refuses other
  private keys.
