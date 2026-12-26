import { armor, Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import { beforeAll, describe, expect, it } from "vitest";

import { secretsResponseSchema } from "@/lib/contracts";
import { readJsonFixture } from "@/lib/render/golden.test-helper";

import { fingerprintOf, sealEnvelope } from "./seal";

const ENVELOPE = readJsonFixture("api/sealed-envelope.json") as Record<string, unknown>;
const MACHINE_KEY = (
  readJsonFixture("api/status-request-ok-workspaces-with-machine-key.json") as {
    machine_key: { recipient: string; fingerprint: string };
  }
).machine_key;

let identity: string;
let recipient: string;
beforeAll(async () => {
  identity = await generateX25519Identity();
  recipient = await identityToRecipient(identity);
});

async function open(ciphertext: string): Promise<unknown> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  return JSON.parse(await decrypter.decrypt(armor.decode(ciphertext), "text"));
}

describe("sealEnvelope", () => {
  it("seals the envelope so that only the machine key's identity opens it, exactly as given", async () => {
    const ciphertext = await sealEnvelope(recipient, ENVELOPE as never);
    await expect(open(ciphertext)).resolves.toEqual(ENVELOPE);
    expect(ciphertext).not.toContain(ENVELOPE.value as string);
  });

  it("gives what the contract delivers to the machine: age's ASCII armor", async () => {
    const ciphertext = await sealEnvelope(recipient, ENVELOPE as never);
    const answer = {
      installation_id: ENVELOPE.installation,
      secrets: [
        { kind: "provider_key", name: "gateway", fingerprint: MACHINE_KEY.fingerprint, ciphertext },
      ],
    };
    expect(secretsResponseSchema.safeParse(answer).success).toBe(true);
  });

  it("refuses an envelope the machine would refuse, before sealing anything", async () => {
    for (const patch of [
      { value: "two words" },
      { version: 0 },
      { destination: "https://x.example" },
    ]) {
      await expect(sealEnvelope(recipient, { ...ENVELOPE, ...patch } as never)).rejects.toThrow();
    }
  });

  it("seals only to an age X25519 recipient, as the machine reports", async () => {
    await expect(
      sealEnvelope(
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl",
        ENVELOPE as never,
      ),
    ).rejects.toThrow();
  });
});

describe("fingerprintOf", () => {
  it("is the fingerprint the machine prints for its key", async () => {
    await expect(fingerprintOf(MACHINE_KEY.recipient)).resolves.toBe(MACHINE_KEY.fingerprint);
    await expect(
      fingerprintOf("age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x"),
    ).resolves.toBe("54fa 1757 4a45 eec0 713a ade2 33ce e992");
  });
});
