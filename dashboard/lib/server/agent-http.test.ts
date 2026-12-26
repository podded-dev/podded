import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  emptyResponse,
  invalidRequest,
  issuesFrom,
  noStore,
  parseJsonBody,
  readBoundedText,
} from "./agent-http";
import { generateToken } from "./tokens";

describe("noStore", () => {
  it("marks a response as not cacheable and returns the same response", () => {
    const response = new Response("x");
    expect(noStore(response)).toBe(response);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("emptyResponse", () => {
  it("has the status, no body, and no-store", async () => {
    const response = emptyResponse(204);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("carries extra headers, such as Retry-After", () => {
    expect(emptyResponse(429, { "Retry-After": "7" }).headers.get("retry-after")).toBe("7");
  });
});

describe("issuesFrom", () => {
  it("lists the field and the contract's own message, nothing from the request", () => {
    const result = z
      .strictObject({ name: z.string().min(2, "Too short.") })
      .safeParse({ name: "x" });
    expect(issuesFrom(result.error!)).toEqual([{ path: "name", message: "Too short." }]);
  });

  it("writes nested paths with dots", () => {
    const result = z
      .object({ a: z.object({ b: z.array(z.number()) }) })
      .safeParse({ a: { b: ["x"] } });
    expect(issuesFrom(result.error!)[0].path).toBe("a.b.0");
  });

  it("removes a secret from a field name the caller invented", () => {
    const token = generateToken("enr_").plain;
    const result = z.strictObject({}).safeParse({ [token]: 1 });
    expect(JSON.stringify(issuesFrom(result.error!))).not.toContain(token.slice(4));
  });
});

describe("invalidRequest", () => {
  it("answers 400 with the issues, not cacheable", async () => {
    const response = invalidRequest([{ path: "known_version", message: "No." }]);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      error: "invalid_request",
      issues: [{ path: "known_version", message: "No." }],
    });
  });

  it("works with no issues (a body that is not JSON)", async () => {
    expect(await invalidRequest([]).json()).toEqual({ error: "invalid_request", issues: [] });
  });
});

describe("readBoundedText", () => {
  const request = (init: RequestInit & { duplex?: string }) =>
    new Request("https://dashboard.test/x", { method: "POST", ...init });

  it("returns the body as text", async () => {
    await expect(readBoundedText(request({ body: "hello" }), 100)).resolves.toBe("hello");
  });

  it("returns an empty string when there is no body", async () => {
    await expect(readBoundedText(request({}), 100)).resolves.toBe("");
  });

  it("returns null for a body over the limit, counted in bytes", async () => {
    await expect(readBoundedText(request({ body: "x".repeat(101) }), 100)).resolves.toBeNull();
    await expect(readBoundedText(request({ body: "é".repeat(60) }), 100)).resolves.toBeNull();
    await expect(readBoundedText(request({ body: "x".repeat(100) }), 100)).resolves.toBe(
      "x".repeat(100),
    );
  });

  it("refuses from Content-Length alone, without reading", async () => {
    let pulled = false;
    const stream = new ReadableStream({ pull: () => void (pulled = true) }, { highWaterMark: 0 });
    const result = await readBoundedText(
      request({ body: stream, headers: { "content-length": "999999" }, duplex: "half" }),
      100,
    );
    expect(result).toBeNull();
    expect(pulled).toBe(false);
  });

  it("stops reading a streamed body once it passes the limit", async () => {
    let chunks = 0;
    const stream = new ReadableStream({
      pull(controller) {
        chunks += 1;
        controller.enqueue(new TextEncoder().encode("x".repeat(64)));
        if (chunks > 1000) controller.close();
      },
    });
    await expect(
      readBoundedText(request({ body: stream, duplex: "half" }), 100),
    ).resolves.toBeNull();
    expect(chunks).toBeLessThan(10);
  });
});

describe("parseJsonBody", () => {
  const schema = z.strictObject({ name: z.string() });
  const send = (body: string, headers: Record<string, string> = {}) =>
    new Request("https://dashboard.test/x", { method: "POST", body, headers });

  it("returns the parsed data for a body that fits the schema", async () => {
    const result = await parseJsonBody(send('{"name":"a"}'), 100, schema);
    expect(result).toEqual({ ok: true, data: { name: "a" } });
  });

  it("answers 413 for a body over the limit", async () => {
    const result = await parseJsonBody(send('{"name":"' + "x".repeat(200) + '"}'), 100, schema);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.response.status).toBe(413);
  });

  it.each([
    ["not JSON", "nope"],
    ["an empty body", ""],
  ])("answers 400 for %s", async (_n, body) => {
    const result = await parseJsonBody(send(body), 100, schema);
    expect(!result.ok && result.response.status).toBe(400);
    expect(!result.ok && (await result.response.json())).toEqual({
      error: "invalid_request",
      issues: [],
    });
  });

  it("answers 400 with the contract's issues for a body that fails the schema", async () => {
    const result = await parseJsonBody(send('{"name":1,"extra":true}'), 100, schema);
    expect(!result.ok && result.response.status).toBe(400);
    const json = !result.ok ? await result.response.json() : null;
    expect(json.issues.length).toBeGreaterThan(0);
    expect(JSON.stringify(json)).not.toContain("true");
  });

  it("makes every refusal not cacheable", async () => {
    for (const body of ["nope", '{"name":1}', "x".repeat(200)]) {
      const result = await parseJsonBody(send(body), 100, schema);
      expect(!result.ok && result.response.headers.get("cache-control")).toBe("no-store");
    }
  });
});
