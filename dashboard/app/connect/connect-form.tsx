"use client";

import { useEffect, useId, useState } from "react";
import { ZodError } from "zod";

import { Button } from "@/components/ui/button";
import {
  type ConnectOpenResponse,
  connectOpenResponseSchema,
  type ConnectSealedToken,
  type ConnectServer,
  MCP_CONNECT_TOKEN_PATTERN,
  MCP_TOKEN_KIND,
  mcpTokenName,
} from "@/lib/contracts";
import { formatUtcDateTime } from "@/lib/installations/format";
import { fingerprintOf, sealEnvelope } from "@/lib/installations/seal";

// The page a connect link opens (#347, ADR 20). A pod's developer, who has no account, pastes their
// own key for each MCP server of the pod's role. Each key is sealed here, in their browser, to the
// machine's key with age, for this pod and its server's host; only the ciphertext is sent. Podded
// stores it and cannot read it, and it never enters the pod: the MCP relay on the machine uses it.
//
// The link's token is in the address's fragment, which a browser sends to no server and puts in no
// Referer: the page reads it here and sends it in the body of its two requests.

const INPUT =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-10 w-full rounded-lg border px-3 text-base transition-colors outline-none focus-visible:ring-3 sm:text-sm";
const LINK =
  "rounded-sm font-medium underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

const LINK_INVALID =
  "This link was already used or has expired. Ask your administrator for a new one.";
const NO_LINK =
  "This page needs a connect link. Open the link exactly as your administrator sent it.";
const FAILED = "Something went wrong. Reload the page and try again.";
const SEAL_FAILED = "Your key could not be sealed in this browser. Reload the page and try again.";

type State =
  | { step: "opening" }
  | { step: "stopped"; message: string }
  | { step: "ready"; token: string; link: ConnectOpenResponse }
  | { step: "done"; link: ConnectOpenResponse; servers: string[] };

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    // Nothing but the body identifies the caller: no cookie is needed or sent.
    credentials: "omit",
    cache: "no-store",
  });
}

/** "Linear personal API key": what a service's key is called, after the service. */
const keyLabel = (server: ConnectServer) =>
  `${server.title} ${server.token.label.charAt(0).toLowerCase()}${server.token.label.slice(1)}`;

export function ConnectForm() {
  const [state, setState] = useState<State>({ step: "opening" });

  useEffect(() => {
    let current = true;
    const token = window.location.hash.slice(1);
    const show = (next: State) => current && setState(next);
    if (!MCP_CONNECT_TOKEN_PATTERN.test(token)) {
      show({ step: "stopped", message: NO_LINK });
      return;
    }
    post("/api/connect/open", { token }).then(
      async (response) => {
        if (response.status === 404) return show({ step: "stopped", message: LINK_INVALID });
        const link = response.ok
          ? connectOpenResponseSchema.safeParse(await response.json().catch(() => null))
          : null;
        show(
          link?.success
            ? { step: "ready", token, link: link.data }
            : { step: "stopped", message: FAILED },
        );
      },
      () => show({ step: "stopped", message: FAILED }),
    );
    return () => {
      current = false;
    };
  }, []);

  if (state.step === "opening") {
    return <p className="text-muted-foreground text-sm">Opening your link…</p>;
  }
  if (state.step === "stopped") {
    return (
      <p role="alert" className="text-sm">
        {state.message}
      </p>
    );
  }
  if (state.step === "done") {
    const titles = state.link.servers
      .filter((server) => state.servers.includes(server.name))
      .map((server) => server.title);
    return (
      <div role="status" className="space-y-3 text-sm">
        <p className="font-medium">
          Connected: {titles.join(", ")} for the pod <code>{state.link.pod_id}</code>.
        </p>
        <p className="text-muted-foreground">
          Your team&apos;s machine picks it up within about a minute. In the pod, start a new agent
          session: its tools are then there, and what your agent does with them is done as you.
        </p>
        <p className="text-muted-foreground">
          This link no longer works. To replace a key, ask your administrator for a new link; to
          stop it for good, revoke it at the service too.
        </p>
      </div>
    );
  }
  return (
    <Paste
      token={state.token}
      link={state.link}
      onStopped={(message) => setState({ step: "stopped", message })}
      onDone={(servers) => {
        // The link is spent: it leaves the address, and with it the browser's history entry.
        window.history.replaceState(null, "", window.location.pathname);
        setState({ step: "done", link: state.link, servers });
      }}
    />
  );
}

function Paste({
  token,
  link,
  onStopped,
  onDone,
}: {
  token: string;
  link: ConnectOpenResponse;
  onStopped: (message: string) => void;
  onDone: (servers: string[]) => void;
}) {
  const id = useId();
  const recipient = link.machine_key?.recipient ?? null;
  // Worked out here from the key sealed to: a fingerprint the dashboard hands over could be anyone's.
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (recipient === null) return;
    let current = true;
    fingerprintOf(recipient).then(
      (computed) => current && setFingerprint(computed),
      () => current && setError(SEAL_FAILED),
    );
    return () => {
      current = false;
    };
  }, [recipient]);

  const intro = (
    <p className="text-muted-foreground text-sm">
      For the pod <code>{link.pod_id}</code> of {link.installation_name}. Your agent in that pod
      then acts in each service as you, with your own rights. This link works once, until{" "}
      {formatUtcDateTime(link.expires_at)}
      {link.servers.length > 1 ? ": paste every key you want to connect now." : "."}
    </p>
  );

  if (recipient === null) {
    return (
      <div className="space-y-4">
        {intro}
        <p role="alert" className="text-sm">
          Nothing can be sealed yet: the machine&apos;s key waits for your administrator&apos;s
          decision. Ask them to confirm it on the Keys &amp; access page, then reload this page.
        </p>
      </div>
    );
  }

  const pasted = link.servers.filter((server) => (values[server.name] ?? "").trim() !== "");

  async function connect() {
    if (recipient === null || fingerprint === null) return;
    setBusy(true);
    setError(null);
    let tokens: ConnectSealedToken[];
    try {
      tokens = await Promise.all(
        pasted.map(async (server) => ({
          server: server.name,
          version: server.version,
          fingerprint,
          ciphertext: await sealEnvelope(recipient, {
            v: 1,
            installation: link.installation_id,
            kind: MCP_TOKEN_KIND,
            // The pod and the host are sealed with the key: it is used for neither another pod nor
            // another host, whatever Podded's database says.
            name: mcpTokenName(server.name, link.pod_id),
            destination: server.host,
            value: values[server.name].trim(),
            version: server.version,
          }),
        })),
      );
    } catch (failure) {
      // The contract's own words for what is wrong with a key; it never quotes it.
      setError(failure instanceof ZodError ? failure.issues[0].message : SEAL_FAILED);
      setBusy(false);
      return;
    }
    let response: Response;
    try {
      response = await post("/api/connect/save", { token, tokens });
    } catch {
      setError(FAILED);
      setBusy(false);
      return;
    }
    setBusy(false);
    if (response.ok) {
      setValues({});
      onDone(pasted.map((server) => server.name));
    } else if (response.status === 404) {
      onStopped(LINK_INVALID);
    } else {
      const answer: unknown = await response.json().catch(() => null);
      const message =
        response.status === 409 && typeof answer === "object" && answer !== null
          ? (answer as { message?: unknown }).message
          : null;
      setError(typeof message === "string" ? message : FAILED);
    }
  }

  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      {intro}

      {link.servers.map((server) => (
        <section key={server.name} className="space-y-2">
          <h2 className="text-base font-semibold">{server.title}</h2>
          <p className="text-sm">
            Paste your own {server.title} {server.token.label.toLowerCase()}.{" "}
            <a
              href={server.token.createUrl}
              target="_blank"
              rel="noreferrer noopener"
              className={LINK}
            >
              Make one in {server.title}
            </a>
            .
          </p>
          <p className="text-muted-foreground text-sm">{server.token.rights}</p>
          {server.connected ? (
            <p className="text-muted-foreground text-sm">
              {server.title} is already connected for this pod: a key pasted here replaces the one
              saved, and leaving this empty keeps it.
            </p>
          ) : null}
          <div className="space-y-1.5">
            <label htmlFor={`${id}-${server.name}`} className="text-sm font-medium">
              {keyLabel(server)}
            </label>
            <input
              id={`${id}-${server.name}`}
              type="password"
              value={values[server.name] ?? ""}
              onChange={(event) => setValues({ ...values, [server.name]: event.target.value })}
              autoComplete="off"
              spellCheck={false}
              className={INPUT}
            />
          </div>
          <p className="text-muted-foreground text-sm">
            The machine sends it to <code>{server.host}</code> only.
          </p>
        </section>
      ))}

      <div className="space-y-1.5">
        <p className="text-sm">Sealed in this browser to the machine key with the fingerprint</p>
        {fingerprint ? (
          <code className="block font-mono text-base tracking-wide">{fingerprint}</code>
        ) : (
          <p className="text-muted-foreground text-sm">Working out the fingerprint…</p>
        )}
        <p className="text-muted-foreground text-sm">
          Only your team&apos;s machine can open what is sealed to it: Podded stores your key but
          cannot read it, and it never enters your pod. Your administrator sees the same fingerprint
          on the Keys &amp; access page, if you want to compare.
        </p>
      </div>

      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}

      <Button type="submit" disabled={busy || pasted.length === 0 || fingerprint === null}>
        {busy ? "Sealing…" : "Seal and connect"}
      </Button>
    </form>
  );
}
