import { createVerify, generateKeyPairSync } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { appJwt, createInstallationTokens } from "./github-token";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const CREDENTIALS = {
  appId: "123456",
  privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};
const NOW = new Date("2026-12-10T12:00:00Z");
const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());

describe("appJwt", () => {
  it("is signed with the App's key (RS256) and names the App, a minute back, 9 minutes ahead", () => {
    const [header, payload, signature] = appJwt(CREDENTIALS, NOW).split(".");
    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decode(payload)).toEqual({
      iss: "123456",
      iat: seconds(NOW) - 60,
      exp: seconds(NOW) + 9 * 60,
    });
    const valid = createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, signature, "base64url");
    expect(valid).toBe(true);
  });
});

describe("installation tokens", () => {
  let now: Date;
  const fetcher = vi.fn<typeof fetch>();
  const tokens = () => createInstallationTokens(CREDENTIALS, { fetch: fetcher, now: () => now });
  const issued = (token: string, expiresAt = "2026-12-10T13:00:00Z") =>
    new Response(JSON.stringify({ token, expires_at: expiresAt }), { status: 201 });

  beforeEach(() => {
    now = NOW;
    fetcher.mockReset().mockImplementation(async () => issued("ghs_one"));
  });

  it("asks for one repository with deployments: write and nothing else", async () => {
    await expect(tokens().tokenFor(4242, "acme/api")).resolves.toBe("ghs_one");

    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://api.github.com/app/installations/4242/access_tokens");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual({
      repositories: ["api"],
      permissions: { deployments: "write" },
    });
    const authorization = new Headers(init?.headers).get("authorization")!;
    expect(authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(decode(authorization.split(".")[1]).iss).toBe("123456");
  });

  it("keeps a token in memory and reuses it for the same repository", async () => {
    const cache = tokens();
    await cache.tokenFor(4242, "acme/api");
    now = new Date(NOW.getTime() + 49 * 60_000);
    await expect(cache.tokenFor(4242, "acme/api")).resolves.toBe("ghs_one");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("asks again after 50 minutes, even if GitHub said it lasts longer", async () => {
    const cache = tokens();
    await cache.tokenFor(4242, "acme/api");
    fetcher.mockImplementation(async () => issued("ghs_two", "2026-12-10T14:00:00Z"));
    now = new Date(NOW.getTime() + 51 * 60_000);
    await expect(cache.tokenFor(4242, "acme/api")).resolves.toBe("ghs_two");
  });

  it("asks again before GitHub's own expiry, when it is sooner", async () => {
    fetcher.mockImplementation(async () => issued("ghs_one", "2026-12-10T12:10:00Z"));
    const cache = tokens();
    await cache.tokenFor(4242, "acme/api");
    now = new Date(NOW.getTime() + 9 * 60_000);
    await cache.tokenFor(4242, "acme/api");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("never shares a token between two repositories", async () => {
    const cache = tokens();
    await cache.tokenFor(4242, "acme/api");
    await cache.tokenFor(4242, "acme/web");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetcher.mock.calls[1][1]?.body as string).repositories).toEqual(["web"]);
  });

  it("throws when GitHub refuses, without the answer in the error", async () => {
    fetcher.mockImplementation(
      async () => new Response(JSON.stringify({ message: "secret detail" }), { status: 422 }),
    );
    await expect(tokens().tokenFor(4242, "acme/api")).rejects.toThrow(
      "Could not get an installation token (422).",
    );
  });
});
