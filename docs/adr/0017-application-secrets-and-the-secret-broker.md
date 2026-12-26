# 17. Application secrets: a placeholder in the pod, the value swapped in by a secret broker

Status: accepted (ticket #298, part of #283). Amends ADR 6: requests to a bound host are decrypted,
in the secret broker only (see Consequences). Built in steps:
#299 a secret reaches its bound host through the broker; #300 common tools and SDKs, and a check
command; #301 the Keys & access page; #302 which pods used which secret, and when.

## Context

A role's pods often need a credential for an outside service: a Stripe test key, a Sentry token, an
internal API key. Today the developer puts it in a `.env` file in the pod, where the AI agent can read
it and, once manipulated, send it to any host its allowlist permits. The git relay (ADR 8) and the
model gateway (ADR 11) already keep their credentials out of the pod; every other credential is still
exposed.

#283 decided the shape. An owner or admin adds an **application secret** in the dashboard: a name, a value, the
hosts it may be sent to (its **bound hosts**) and the roles whose pods get it. The value is sealed in
their browser to the machine key (ADR 16). Each pod of those roles gets a **placeholder** under the
secret's name, and the **secret broker** on the machine swaps the placeholder for the value in requests
to a bound host. This ADR settles what #283 left open, so that #299 to #302 can be built without
reopening it. Swapping a header inside HTTPS means decrypting it, which ADR 6 ruled out ("HTTPS is never
decrypted"). That changes for bound hosts only, in a separate component, never in the egress proxy.

## Decision

1. **A small service of our own, in Go, with the standard library only.** `pod/secret-broker/`, image
   `pod-secret-broker`, built on `main` and pinned in the tool catalog like the git relay (ADR 10,
   ADR 8 §1), deployed by the agent. It is `net/http`'s reverse proxy (`httputil.ReverseProxy`)
   behind a `crypto/tls` server, with no third-party module. Weighed against a maintained intercepting
   proxy (mitmproxy, with an addon for the swap):
   - **Per-host authorities** (§3): the broker's `GetCertificate` picks the authority by host and
     issues the leaf in memory. mitmproxy is built around one authority per installation
     (`mitmproxy-ca.pem`). Per-host authorities would mean leaves made in advance and passed with
     `--certs`, and turning off its default of copying the real certificate's names into the leaf
     (`upstream_cert`), which our name constraints would refuse.
   - **Verifying the real host:** both verify by default. The broker verifies against the public
     authorities of its own image (Debian's `ca-certificates`, pinned with it), never against its own
     per-host authorities (§3).
   - **Streaming:** `ReverseProxy` flushes each write as it comes (`FlushInterval: -1`; server-sent
     events always), over HTTP/1.1 and HTTP/2 on both sides, with trailers and upgrades. mitmproxy holds
     whole bodies in memory unless it is told to stream (`stream_large_bodies`, or flow by flow).
   - **Image size:** a static binary on the Debian base the other images use, about 35 MB compressed,
     against about 100 MB for mitmproxy's image (Python and its dependencies).
   - **What it logs:** the line of §8 and nothing else. mitmproxy's event log and flow output print
     URLs unless every option is set right, and a later version's default could print more.
   - **Attack surface:** the broker does one thing. mitmproxy is an inspection tool with many modes
     (transparent, SOCKS, WireGuard, DNS, HTTP/3) and a web interface.
   - **Pinned and published:** the broker follows ADR 10 like the git relay; mitmproxy would be a
     third-party image pinned in the chart's `values.yaml` like Squid, with our addon mounted beside it.
     Either works.
   - **Who maintains it:** we do, a few hundred lines. The HTTP and TLS code under it is Go's,
     maintained by the Go team. mitmproxy is maintained, but the addon API and option defaults we
     would depend on change between versions.

   Not chosen either: a Python service from the standard library, like the git relay. Python's
   standard library has no HTTP/2, and an HTTP/1.1 intermediary written by hand (chunked bodies,
   `Expect: 100-continue`, keep-alive, upgrades) is where request smuggling bugs live. The git relay
   passes an opaque stream; the broker must parse and rewrite HTTP.

2. **Squid sends a bound host to the broker as a parent proxy, with the pod's own credentials, and the
   broker checks them itself.** The egress proxy keeps every job of ADR 6: it authenticates the pod,
   applies the allowlist, logs every connection, and never decrypts. A role that holds at least one
   applied application secret, and has at least one pod, gets these lines in its role file
   (`render_egress`), after the ones it has today:

   ```
   cache_peer secret-broker.private-ai-broker.svc.cluster.local parent 3129 0 no-query no-digest no-netdb-exchange login=PASSTHRU name=broker_<role>
   acl role_<role>_secret_pods proxy_auth <the role's pods>
   acl role_<role>_bound dstdomain -n <the bound hosts of the secrets the role holds>
   cache_peer_access broker_<role> allow role_<role>_secret_pods role_<role>_bound
   cache_peer_access broker_<role> deny all
   never_direct allow role_<role>_secret_pods role_<role>_bound
   ```

   - **The bound hosts here are the ones the machine applied**: in both the secret's sealed list and
     the settings' copy (§7). A host only the settings name is never routed, so an edit in the
     dashboard alone never makes anything decrypted. A secret the machine has not applied (it cannot
     be opened, or its version is refused) routes nothing.
   - The `http_access` rules are unchanged and decide first: a host outside the allowlist is refused
     before any routing, and a bound host is in the allowlist anyway (§6).
   - `login=PASSTHRU` passes the pod's `Proxy-Authorization` (its id and token, ADR 6 §2) on the
     CONNECT the proxy sends the broker. The broker checks the token itself, so it trusts the proxy for
     the allowlist but not for who the pod is. The pod gets no new credential.
   - **What the broker knows of the pods** is the Secret `secret-broker-pods` in its namespace, written
     by the agent like the git relay's `git-relay-pods` (ADR 8 §3): for each routed pod, the `sha256`
     of its proxy token and the names of the secrets its role holds. Hashes and names only.
   - The broker accepts a CONNECT only to port 443 of a host bound to a secret that pod's role holds,
     so a routing mistake in Squid cannot make it decrypt anything else.
   - `never_direct`: while the broker is down, those hosts answer 503 to those pods, never a direct
     tunnel. Every other host is tunnelled as today.
   - Each role file declares its own peer (`name=broker_<role>`), all to the same address, so a role
     file stays independent of the others and of the order Squid reads them in. A role with no pod
     gets none of these lines: Squid refuses an empty `proxy_auth` list (as `_role_file` knows).
   - **Only the pods of a role holding a secret bound to a host go to the broker, and only for that
     host**: below, the **routed pods** of that host. The list names the role's pods, not the previews
     that also use its role file (§11). A role that may reach `api.stripe.com` but holds no secret for
     it is tunnelled as today: not decrypted, and in need of no new trust.
   - **This narrows #283's test** "a placeholder from a role that does not hold it is refused and
     logged": the broker refuses and logs it when the pod is routed for that host (its role holds
     another secret bound there, §4). A pod whose role holds no secret for the host is not routed, and
     its request goes through the tunnel unswapped. The placeholder is worth nothing there. Decrypting
     every role's traffic to a bound host, to catch it, would decrypt pods that have nothing to swap,
     and make all of them trust the broker.

   Not chosen: the proxy telling the broker who the pod is with a shared password (`login=*:<password>`
   sends the name Squid authenticated). The broker would have to believe whatever name the proxy sends;
   with `PASSTHRU` it checks the pod's own token.

3. **One certificate authority per bound host, made by the agent, its private half only in the
   broker's Secret.**
   - The agent makes it with `openssl` (already required by `install.sh`) when a host is first bound
     as the machine applied it (§2), never for a host only the settings name: an ECDSA P-256 key and a
     self-signed certificate valid 10 years, with
     `basicConstraints = critical, CA:true, pathlen:0`, `keyUsage = critical, keyCertSign, cRLSign`,
     `extendedKeyUsage = serverAuth` and `nameConstraints = critical, permitted;DNS:<host>,
     excluded;DNS:.<host>, excluded;IP:0.0.0.0/0.0.0.0, excluded;IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0`:
     the host itself, none of its subdomains, and no IP address. A stolen key can sign for that one
     host only, and only clients that trust it, the installation's own pods, would believe it.
   - The private half goes into the Secret `secret-broker-authorities` in the broker's namespace, with
     `kubectl create|replace` on stdin: never `apply`, which copies the object into an annotation
     (ADR 11 §9), never a command's argument, a file, a log, a report or a pod. The agent keeps no other
     copy; if that Secret is lost, it makes new authorities.
   - The broker issues each leaf in memory: a P-256 key made for it, the bound host as its only name,
     valid 7 days from one hour back (for clocks that differ), renewed when less than 2 days are left.
     A leaf's key is never written anywhere.
   - **Pods get the public halves in one bundle**: the ConfigMap `secret-broker-trust` in the pods
     namespace, one PEM file with every bound host's authority, mounted read-only in each pod whose role
     holds a secret. At start the entrypoint writes one file from the image's system authorities plus
     the broker's, and points `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`, `PIP_CERT`,
     `GIT_SSL_CAINFO` and `CURL_CA_BUNDLE` at it (#300). One bundle serves every role: an authority
     vouches for its own host only, and a pod whose role holds no secret for that host is tunnelled
     there (§2), so trusting it changes nothing.
   - **A host bound:** its authority is made, its public half added to the bundle; the pods of the
     roles holding a secret bound to it restart (below), and Squid routes them to the broker. An
     authority in use never changes, so binding a new host never breaks the others.
   - **A host no longer bound by any secret:** Squid stops routing it, its private half is deleted from
     the broker's Secret (it then exists nowhere) and its public half leaves the bundle. A pod that
     still trusts it until its next start trusts an authority whose key no longer exists.
   - **When pods restart.** A process reads its environment and its trust when it starts, so each pod's
     template carries a hash of what its role's secrets give it: their names, placeholders, bound hosts
     and their authorities' fingerprints (as ADR 11 §8 does for the gateway). Giving a secret to a role
     or taking it away, or changing its bound hosts, restarts that role's pods; the dashboard says so
     before saving. **Replacing a value restarts nothing**: the value is in the broker only.

   Not chosen: one authority for the installation, constrained to every bound host. Binding a new host
   would replace it, and every pod would distrust every bound host until it restarted.

4. **The swap: the exact placeholder, in request header values; anything else refused.** For each
   request in a pod's tunnel, the broker:
   - Refuses it unless its host (`Host`, or `:authority` in HTTP/2) is the tunnel's bound host, with
     `:443` or no port. Otherwise a pod could ask a shared front end (a CDN) to deliver a request
     carrying the value to another site.
   - Refuses `TRACE` and `TRACK`: a server that answers them sends the request back, headers included.
   - Looks for the placeholder prefix (§5) in every request header value. Each occurrence must be the
     whole placeholder of a secret that the pod's role holds, that the machine applied, and that is
     bound to this host by both its sealed list and the settings (§7). Each is replaced by its value; a
     header value may hold several. Anything else refuses the whole request: another secret's
     placeholder, one the role does not hold, one not bound here, one whose value the machine could not
     apply, a truncated one. Header names are not looked at.
   - Refuses a request with a placeholder in its path or query: it would not be swapped there (§11).
     Bodies are not read: they pass through as a stream.
   - Sends a request without any placeholder on as it is: a pod's own credentials for the host pass
     through, decrypted and never logged.
   - Adds no header (no `Via`, no `X-Forwarded-For`) and changes nothing else in the request.
   - Opens its own TLS connection to the host on port 443, with the host as SNI, verified against the
     public authorities of its image (§1). A certificate that does not verify is a **502** saying so,
     and nothing is sent. It follows no redirect: the client gets the 3xx, and its next request is
     judged on its own host.
   - Passes the **response back unchanged**, written as it arrives. The broker sets no size or duration
     limit of its own; the egress proxy's tunnel timeouts apply as today.

   A refusal is a **403** whose short text body says what was wrong and what to do (for example "this
   pod's role does not hold that secret", "STRIPE_KEY is not bound to api.example.com"), never a value,
   plus a log line (§8). A value holds no control character and no space (§7), so it cannot add a header
   line or break one.

5. **The placeholder: `podded_placeholder_` and 32 random characters**, for example
   `podded_placeholder_k3q7wz2n5x4m6pa2hb7ve5ty4rc3dj6s`. The random part is 20 bytes from a
   cryptographic generator, in lowercase base32 (`a-z 2-7`), so it is unrelated to the value and two
   placeholders never meet. It uses only `a-z 2-7 _`, within what the entrypoint passes to SSH sessions
   (`[A-Za-z0-9:/@.,_-]`), and is safe in a header, a URL, a shell and JSON. The prefix makes it
   recognizable: to a developer who prints the variable, to the broker that looks for it, and to a
   secret scanner that finds it in a commit. It is not a credential, and members see it: knowing
   another secret's placeholder gets a pod a 403 (§4). The dashboard makes it when the secret is
   created, unique in the installation, and keeps it when the value, the bound hosts or the roles
   change. Removing a secret and adding it again gives a new one.

6. **Contract 1: `applicationSecrets`.** Workspace settings gain an optional list: the public part of
   each secret, never its value.

   ```json
   "applicationSecrets": [{ "name": "STRIPE_KEY",
                            "placeholder": "podded_placeholder_k3q7wz2n5x4m6pa2hb7ve5ty4rc3dj6s",
                            "boundHosts": ["api.stripe.com"], "roles": ["backend"] }]
   ```

   | Field | Rule |
   | --- | --- |
   | `name` | The environment variable the pods get: `[A-Za-z_][A-Za-z0-9_]{0,63}` (within the sealed secrets' `name` rule, Contract 2). None twice, even ignoring case. Not a name the pod already has (those the agent and the base image set, listed with the contract, and `PATH`, `HOME`, `USER`, `SHELL`, `TERM`), and not starting with `PODDED_`, which Podded keeps for itself. |
   | `placeholder` | As in §5. None twice. |
   | `boundHosts` | 1 to 10 hosts, by the `egressHosts` rule (exact lowercase hostnames, no wildcard, port or scheme). None twice. |
   | `roles` | Role aliases of the same settings, none twice. May be empty: the secret is kept, and no pod gets it. |

   - At most 50 secrets. Strict, like the rest of Contract 1.
   - **Every bound host must be in each receiving role's `egressHosts`.** A version that breaks this is
     refused, by the dashboard's schema and by the agent (`invalid_settings`), so binding a secret never
     widens what a role may reach without anyone noticing.
   - Absent or empty, everything renders byte for byte as before (§10).
   - These bound hosts are a copy, for display and validation, which can only narrow the sealed list.
     Where a value may go, and what is decrypted, is decided with the sealed list (§2, §7).

7. **The sealed envelope of `kind: application_secret`: its `destination` is the list of bound
   hosts.** ADR 16 §5's envelope, with the secret's name, and the sorted list of its bound hosts (1 to
   10, the `egressHosts` rule, none twice) where the provider key has one host:

   ```json
   { "v": 1, "installation": "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70", "kind": "application_secret",
     "name": "STRIPE_KEY", "destination": ["api.stripe.com"], "value": "sk_test_…", "version": 1 }
   ```

   - `value`: 1 to 4096 printable ASCII characters with no space, as for the provider key.
   - `v` stays 1: the fields are the same, and an agent that does not know a kind never opens it
     (ADR 16 §14).
   - The agent opens and checks it as it does the provider key (installation, kind, name, version) and
     gives the broker the value with its sealed list. **The broker uses a value only for a host that is
     both in its sealed list and in the settings' copy**: the settings can narrow where a value goes,
     never widen it. Removing a bound host or a role needs no new value; binding another host means
     entering the value again, sealed with the new list.
   - A settings' copy that names a host the sealed list lacks is reported with a new state,
     `bound_hosts_changed` (shown as "bound hosts changed: enter the secret again"): the value is
     applied, for the hosts in both lists only. Not `destination_changed`, which Contract 2 defines as
     not applied, and which stays the provider key's. A value sealed to another machine key is
     `cannot_be_opened` ("enter it again"), as in ADR 16. A secret of the settings the machine has no
     value for at all is `value_missing`, with `source` and `version` both `null`: no value came from
     anywhere (settled in #299). It routes nothing and needs no authority, but its roles' pods still get
     its placeholder, which is the settings'.
   - The values are the Secret `secret-broker-values` in the broker's namespace, written like the
     authorities (§3): for each applied secret, its placeholder, its value and the hosts it applies to.
     Read by the broker only, never logged, never reported. The agent keeps each secret's sealed list
     in its versions file (`secret-versions.json`), as it keeps the provider key's destination
     (ADR 16 §14), so the routing and the authorities survive a restart while the dashboard's list
     cannot be read. Then the broker keeps what it has (unknown is not none, ADR 16 §7). Keeping never
     widens anything, since each value travels with its sealed list.
   - A secret set on the machine (`secret set application_secret <name> --destination <host>`, the
     option repeated for each bound host; ADR 16 §11, #289) wins over the dashboard's, as for the
     provider key. Its placeholder and roles still come from the settings, so it needs its entry in
     `applicationSecrets` too.

8. **Logging: one line per request, never content.** On stdout, rotated by the kubelet like the egress
   proxy's (ADR 6 §6):

   ```
   <UTC time> pod=<id> host=<host> method=<method> secret=<names|-> outcome=<word> status=<code>
   ```

   `secret` names the secrets injected, or the one whose placeholder was refused. `outcome` is `sent`,
   `refused_placeholder`, `refused_in_url` (a placeholder in the path or query), `refused_host`,
   `refused_method`, `host_unverified`, `host_unreachable`, `bad_credentials` or `broker_untrusted`
   (below). `status` is what the pod got. Never a header, a path, a query string or a body: they are
   the client's content, and headers carry the values. A connection that sends nothing (Squid's probes
   of its peer) is not logged. A tool in the pod that refuses the broker's certificate (it does not
   read the pods' bundle, §3) sends no request: its line is the tunnel's, `method=CONNECT secret=-
   outcome=broker_untrusted status=200` (the 200 its CONNECT got), with a hint on stderr (#300). The
   broker recognises the client's alert, also when OpenSSL sends it in the clear in TLS 1.3, as curl,
   Node.js, Python and git do; and a tunnel closed within 10 seconds of its handshake without a
   request, as newer curl does when it checks the certificate only once the handshake is over.

   **Counts in the status report** (#302): the broker keeps in memory, per secret and pod, how many
   requests it injected the secret into, how many it refused, and when it last injected it.
   `secret-broker stats` prints them as JSON; the agent runs it with `kubectl exec`, as it runs the git
   relay's verify (ADR 8). Names, counts and times only. Each application secret's entry in Contract 2's
   `secrets` gains an optional `use`: `{since, pods: [{pod, injected, refused, last_used}]}`, `since`
   being when the broker started counting. The counts start again from zero when the broker restarts;
   **the dashboard keeps the latest `last_used` it was told** per secret and pod, so a restart of the
   broker or the machine never loses when a secret was last used. The log lines are the full record.

9. **Lockdown.** The broker runs in its own namespace, `private-ai-broker`, under Pod Security
   `restricted`: not root, a read-only root filesystem, no capability, no service account token, and no
   Role or RoleBinding anywhere. It has no Kubernetes rights. The chart makes the namespace, its
   default deny, the Service (`secret-broker:3129`) and the broker's policy:
   - it accepts connections from the egress proxy's pods only, on 3129;
   - it opens DNS and TCP 443 only, never to `workspaces.egressProxy.blockedCidrs` (the cluster, the
     machine, its local network, metadata), like the proxy and the gateway.

   The egress proxy gains the broker on 3129, and nothing else, through a policy the agent writes in
   the proxy's namespace while the broker runs. Pods never reach the broker directly: their own policy
   is unchanged.

10. **Off by default.** With no application secret in the settings, the agent deploys no broker (no
    replica), makes no authority, writes no `secret-broker-*` object and no proxy policy for it, and
    gives no pod a bundle or a trust variable. The role files, the proxy's configuration and every pod
    render byte for byte as today. When the last secret goes, all of it is removed, the authorities'
    private halves with it.

11. **Not supported**, and said plainly in the docs (#300):
    - APIs that sign each request with the key (AWS SigV4, signed webhooks): a signature made with the
      placeholder is wrong, and the broker cannot sign again. A dedicated relay per service, later.
    - A placeholder in a query string or a body (refused, or passed unswapped, §4), or in HTTP Basic
      authentication, where base64 hides it (passed unswapped; the host refuses it).
    - Client libraries that check a key's shape before sending: a placeholder does not look like
      `sk_…`.
    - Tools that ignore the system and environment trust settings (some Rust clients with built-in
      roots, certificate pinning): they fail on a bound host, in its routed pods.
    - Mutual TLS to a bound host: the broker cannot present the pod's client certificate.
    - Previews (#234): a preview uses its role's file under its own identity, and gets no application
      secret. It runs a pull request's code, and whether that code may use the role's secrets is the
      previews spec's to decide. Its traffic to a bound host is tunnelled as today.
    - HTTP/3: pods reach the outside only through the egress proxy, over TCP.
    - Anything but HTTPS on port 443, as for the egress proxy.

## What the spike showed

A throwaway spike, in Docker without internet:

- **Routing.** The chart's pinned Squid (`ubuntu/squid:6.6-24.04_edge`), with the chart's `squid.conf`
  and auth helper, role files as in §2, a fake broker and a fake upstream:
  - A pod whose role holds a secret, to its bound host: the broker received `CONNECT
    api.bound.test:443` with `Proxy-Authorization: Basic` and the pod's own id and token (plus Squid's
    `Cache-Control` and `Connection: close`). The same pod to another allowed host, and a pod of another
    role allowed to the same bound host, were tunnelled directly, and the broker saw nothing.
  - Wrong or no credentials: 407. A host outside the allowlist: 403. The broker saw nothing.
  - From today's role files, adding the broker's lines then `squid -k parse` and `-k reconfigure` (what
    `run-proxy` does) changed the routing live. Two role files, each declaring its own peer to the same
    address, parsed and both routed.
  - With the broker stopped, the bound host answered 503 to that pod; other hosts kept working.
  - Squid opens empty connections to its peer (its probes): the broker must expect them.
- **Certificates.** An authority made by Ubuntu 24.04's `openssl` 3.0.13 with §3's extensions, and
  leaves it signed: curl 8.5 and Python 3.12 (OpenSSL 3.0.13), Node 22's `fetch` with
  `NODE_EXTRA_CA_CERTS` and Go 1.23's `net/http` with `SSL_CERT_FILE` all accepted the leaf for the host,
  and all refused the leaves for a subdomain, for another host and for an IP address ("excluded subtree
  violation", "permitted subtree violation", Go's "not authorized to sign for this name").

## What it protects, and what it does not

- **Protects** the value from everything in the pod: it is never in the pod's environment, files or
  processes, and the developer, the AI agent and the pod's code only ever see the placeholder. A
  manipulated agent cannot send the value to another host: the broker sends it only to its sealed hosts,
  verified against public authorities. A dashboard breach can neither read it (ADR 16) nor send it
  elsewhere (§7).
- **Does not protect** against *using* the secret, which is its purpose: whoever is in a receiving pod
  can make requests with it to its bound hosts and read what they answer. A host that sends the
  request's headers back (an echo or request-bin service, a debug endpoint, an error that quotes the
  key) gives the value to the pod. Binding a secret to a host is trusting that host with it, and the
  dashboard warns about hosts anyone can write to (#301).
- **The broker sees the requests** that routed pods send to bound hosts, content included: on the
  client's machine, never at Podded, and never logged. The security model page says so.
- **The egress proxy is trusted** for the allowlist and for passing the pod's credentials on, not for
  who the pod is: the broker checks the token. A compromised proxy already sees every pod's token
  (ADR 6), so it could make the broker use a secret towards that secret's bound hosts, as the pod could.
  It never sees the value: the broker talks to the host directly.
- **A pod's proxy token copied** into another pod of the machine lets that pod use the first pod's
  secrets, towards their bound hosts only (as ADR 6 and ADR 8 say of the proxy and the relay).
- **Root on the machine** can read everything: the values and the authorities' private halves are in
  the cluster's Secrets.

## Consequences

- ADR 6's "HTTPS is never decrypted" has one exception now: a bound host's routed pods (§2), inside
  the broker. The egress proxy itself still never decrypts.
- Everything a routed pod sends to a bound host goes through the broker, including tools that do not
  use the secret (Claude Code, if `api.anthropic.com` were bound). A tool that ignores the trust
  variables then fails on that host (§11). #300's matrix says what works: the smoke harness runs it
  (`pod/tests/smoke.py`), and the docs' Application secrets guide lists it with the exceptions.
- A pod gets a new secret, loses one, or trusts a new bound host at its next start, so those changes
  restart the role's pods. A replaced value needs no restart: the broker reads its Secret again when the
  mount changes, within about a minute, like the proxy's tokens (ADR 6). A removed secret stops being
  sent within that minute.
- The authorities' private halves are the most sensitive new secret on the machine. Name constraints,
  one authority per host, a key that never leaves the broker's Secret, and trust given only by the
  installation's own pods limit what a stolen one could do.
- The broker is on the path of every routed request: while it is down, those requests get a 503, never
  a fallback around it.
- Go joins the repository: a CI job builds and tests `pod/secret-broker/`, and its image is rebuilt for
  Go and Debian security releases like the others.
