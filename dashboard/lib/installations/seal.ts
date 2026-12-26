import { armor, Encrypter } from "age-encryption";

import { AGE_RECIPIENT_PATTERN, type SealedEnvelope, sealedEnvelopeSchema } from "@/lib/contracts";

// Sealing a secret in the browser to the machine key (#287, ADR 16), with age's official TypeScript
// implementation: no cryptography of our own. Runs in the administrator's browser, so the value never
// leaves it in plain text; only the machine, which holds the private half, can open what this makes.

/**
 * Seals `envelope` to `recipient` and returns age's ASCII armor, which is what the dashboard stores
 * and the machine reads with `age -d`. The envelope is checked against the contract first, so nothing
 * the machine would refuse is ever sealed. Only an age X25519 recipient (what the machine reports) is
 * accepted. Throws when either is not.
 */
export async function sealEnvelope(recipient: string, envelope: SealedEnvelope): Promise<string> {
  if (!AGE_RECIPIENT_PATTERN.test(recipient)) throw new Error("Not a machine key.");
  const checked = sealedEnvelopeSchema.parse(envelope);
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  return armor.encode(await encrypter.encrypt(JSON.stringify(checked)));
}

/**
 * The fingerprint of a machine key, as the machine prints it (ADR 16): the first 32 hex characters of
 * the SHA-256 of the recipient's text, in 8 groups of 4. Worked out here, in the browser, from the key
 * it seals to: a fingerprint read from the database could be anyone's.
 */
export async function fingerprintOf(recipient: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(recipient));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
  return hex.match(/.{4}/g)!.join(" ");
}
