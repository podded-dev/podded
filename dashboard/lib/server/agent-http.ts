import "server-only";

import type { z } from "zod";

import { redact } from "./redact";

// What the routes without a user session (/api/agent/*, /api/connect/*) have in common: how they
// answer and how they read a request body. Kept in one place because the redaction of what a caller sent is security
// sensitive, and three copies of it would drift.

/** Sets `no-store` on a response and returns it: nothing between us and an agent may keep one. */
export function noStore(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/** A response with a status, no body, and no-store. */
export function emptyResponse(status: number, headers?: HeadersInit): Response {
  return noStore(new Response(null, { status, headers }));
}

/**
 * The client's address, as the proxy in front of the dashboard reports it: the LAST entry of
 * X-Forwarded-For, which is the one that proxy appended. The first entries are whatever the caller
 * sent, so a caller could rotate them to dodge a limit. This assumes exactly one trusted proxy in
 * front (several would make every client share the last proxy's address), and that is for the
 * deployment (ticket #33) to guarantee. Without a proxy the header is invented by the caller and
 * a limit by address only slows down honest mistakes: a token's entropy is what protects it.
 */
export function clientAddress(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
}

export type RequestIssue = { path: string; message: string };

/**
 * What was wrong with a request, as a list an agent can log: the field and the contract's own
 * message, never the value that was sent. A field name is still caller text, so it goes through
 * redact like anything else.
 */
export function issuesFrom(error: z.ZodError): RequestIssue[] {
  return error.issues.map((issue) => ({
    path: String(redact(issue.path.join("."))),
    message: String(redact(issue.message)),
  }));
}

/** 400, with the issues (an empty list when the body was not even JSON). */
export function invalidRequest(issues: RequestIssue[]): Response {
  return noStore(Response.json({ error: "invalid_request", issues }, { status: 400 }));
}

/**
 * The request body as text, or null when it is over `max` bytes. Stops reading at the limit, so an
 * oversized upload is never held in memory: the declared length is checked first, and a body that
 * does not declare one (chunked) is cut off as soon as it passes the limit.
 */
export async function readBoundedText(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return "";

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > max) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * Reads the body of a request and checks it against a contract schema: the whole "is this a valid
 * request" step of an agent route. Returns the parsed data, or the response to send back: 413 for
 * a body over `max` bytes, 400 for one that is not JSON or breaks the schema (naming the fields,
 * never echoing the values).
 */
export async function parseJsonBody<T extends z.ZodType>(
  request: Request,
  max: number,
  schema: T,
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; response: Response }> {
  const text = await readBoundedText(request, max);
  if (text === null) return { ok: false, response: emptyResponse(413) };

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, response: invalidRequest([]) };
  }

  const parsed = schema.safeParse(json);
  if (!parsed.success) return { ok: false, response: invalidRequest(issuesFrom(parsed.error)) };
  return { ok: true, data: parsed.data };
}
