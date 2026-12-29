import Link from "next/link";

import type { SecretTest } from "@/lib/contracts";
import {
  type EnterAgainReason,
  providerKeyProblem,
  type ProviderKeyStatus,
} from "@/lib/installations/provider-key";

const ENTER_AGAIN: Record<EnterAgainReason, string> = {
  "not-sealed":
    "It was saved before keys were sealed in the browser, so Podded could read it. Entered again, only the machine can.",
  "machine-key-changed":
    "It was sealed to a machine key that is no longer the confirmed one, so the machine cannot open it.",
  "machine-key-pending":
    "The machine reported a new key: once an owner or admin confirms it, the key sealed to the old one cannot be opened. Nothing is sealed until then.",
  "cannot-be-opened": "The machine cannot open it: it was not sealed to the key the machine holds.",
};

const label = (text: string) => <strong className="font-semibold">{text}</strong>;

/**
 * The provider key's status in one line, as the machine and the dashboard know it: never the key,
 * which the dashboard cannot read. Shared by the Keys & access page and the Model gateway page.
 */
export function ProviderKeyStatusText({
  installationId,
  status,
}: {
  installationId: string;
  status: ProviderKeyStatus;
}) {
  switch (status.status) {
    case "no-gateway":
      return (
        <>
          {label("No gateway.")} The key is for the model gateway&apos;s provider:{" "}
          <Link href={`/installations/${installationId}/gateway`} className="underline">
            set up the model gateway
          </Link>{" "}
          first.
        </>
      );
    case "none":
      return <>{label("Not saved.")} No key is saved: the gateway cannot reach the provider.</>;
    case "saved":
      if (status.inUse && status.test) {
        return (
          <KeyTested
            installationId={installationId}
            version={status.version}
            destination={status.destination}
            test={status.test}
          />
        );
      }
      if (status.inUse) {
        return (
          <>
            {label("Saved, in use, being tested by the machine.")} Version {status.version}: the
            gateway sends it to <code>{status.destination}</code>. If no result shows within a few
            minutes, <UpdateTheMachine installationId={installationId} />: an agent from before key
            tests does not test it.
          </>
        );
      }
      return (
        <>
          {label("Saved, being tested by the machine.")} Version {status.version}, sealed for{" "}
          <code>{status.destination}</code>. The machine applies and tests it at its next poll.
          {status.machineReports ? null : (
            <>
              {" "}
              If it does not show as in use within a few minutes,{" "}
              <UpdateTheMachine installationId={installationId} />: an agent from before sealed keys
              does not read them.
            </>
          )}
        </>
      );
    case "enter-again":
      return (
        <>
          {label("Enter the key again.")} {ENTER_AGAIN[status.reason]}
        </>
      );
    case "destination-changed":
      return (
        <>
          {label("Destination changed: enter the key again.")} It was sealed for{" "}
          <code>{status.destination}</code>, and the gateway&apos;s address is now{" "}
          <code>{status.gatewayHost}</code>: the machine never sends it there.
        </>
      );
    case "older-version-refused":
      return (
        <>
          {label("Older version refused.")} The machine refused version {status.version}: it already
          holds a newer key, or this one was removed. Enter the key again.
        </>
      );
    case "set-on-machine": {
      const ignored =
        status.ignoredVersion === null ? null : (
          <>
            {" "}
            The key saved here (version {status.ignoredVersion}) is not used while it is set: it
            applies again if the machine&apos;s is removed, unless you remove it here too.
          </>
        );
      return status.destinationChanged ? (
        <>
          {label("Set on the machine. Destination changed: set it again there.")} It was set for
          another host than the gateway&apos;s address, <code>{status.gatewayHost}</code>: the
          machine never sends it there, so the gateway has no key.{ignored}
        </>
      ) : (
        <>
          {label("Set on the machine.")} The gateway sends it to <code>{status.gatewayHost}</code>.
          It never passed through Podded, which can neither read nor replace it.
          <MachineKeyTested status={status} />
          {ignored}
        </>
      );
    }
    case "removed":
      return status.takenOff ? (
        <>{label("Removed.")} The gateway no longer has it.</>
      ) : (
        <>{label("Removed.")} The machine takes it off the gateway at its next poll.</>
      );
  }
}

/** What is wrong with a key set on the machine, once the machine tried it. Nothing when it works. */
function MachineKeyTested({ status }: { status: ProviderKeyStatus }) {
  const found = providerKeyProblem(status);
  if (!found) return null;
  const host = <code>{found.host}</code>;
  return found.problem === "refused" ? (
    <>
      {" "}
      The machine tried it, and {host} answered HTTP {found.httpStatus}: check it, and set it again
      there.
    </>
  ) : (
    <> The machine cannot reach {host}: check that it can reach the internet.</>
  );
}

function UpdateTheMachine({ installationId }: { installationId: string }) {
  return (
    <Link href={`/installations/${installationId}`} className="underline">
      update the machine
    </Link>
  );
}

/**
 * What the provider answered the machine that tried the key in use (#288), and what to do about it:
 * worked out from the answer's HTTP status and the provider's error code, all the machine reports.
 */
function KeyTested({
  installationId,
  version,
  destination,
  test,
}: {
  installationId: string;
  version: number;
  destination: string;
  test: SecretTest;
}) {
  const host = <code>{destination}</code>;
  const gatewayAddress = (
    <>
      check the gateway&apos;s address on the{" "}
      <Link href={`/installations/${installationId}/gateway`} className="underline">
        Model gateway
      </Link>{" "}
      page
    </>
  );
  switch (test.result) {
    case "valid":
      return (
        <>
          {label("Saved, in use, tested valid.")} Version {version}: {host} accepts it.
        </>
      );
    case "unreachable":
      return (
        <>
          {label("Saved, in use, provider unreachable.")} The machine cannot reach {host}: check
          that it can reach the internet, and {gatewayAddress}. It tries again 10 minutes later.
        </>
      );
    case "refused": {
      const { http_status, code } = test;
      const answered = (
        <>
          {host} answered HTTP {http_status}
          {code ? (
            <>
              {" "}
              (<code>{code}</code>)
            </>
          ) : null}
        </>
      );
      // Busy or failing: that says nothing of the key, and the machine asks again.
      if (http_status === 429 || http_status >= 500) {
        return (
          <>
            {label("Saved, in use, not tested.")} {answered}:{" "}
            {http_status === 429 ? "it is limiting requests" : "it failed to answer"}. The machine
            tries again 10 minutes later.
          </>
        );
      }
      const hint =
        http_status < 400 ? (
          <>It sent the machine elsewhere, where the key never goes: {gatewayAddress}.</>
        ) : http_status === 404 ? (
          <>It has no model list there: {gatewayAddress}.</>
        ) : code === "invalid_api_key" || http_status === 401 || http_status === 403 ? (
          <>
            Check that it is an API key, not an organization key or a key id (on Together: a key
            from API Keys), then enter it again.
          </>
        ) : (
          <>Check the key, and {gatewayAddress}.</>
        );
      return (
        <>
          {label("Refused by the provider.")} The machine tried version {version}, and {answered}.{" "}
          {hint}
        </>
      );
    }
  }
}
