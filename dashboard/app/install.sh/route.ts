import { connection } from "next/server";

import { buildInstallScript, readInstallScriptConfig } from "@/lib/install-script/build";

// GET /install.sh: the bootstrap a client pipes into `sudo bash`. Public, and built only from the
// dashboard's own environment (release version, checksum, download address, its own address):
// never from the request, so a Host header or a query string cannot change what a client runs as
// root. Missing or invalid configuration answers 503 with no detail.
export async function GET(): Promise<Response> {
  // Read at request time, never prerendered: a build has no release to point at.
  await connection();

  const config = readInstallScriptConfig(process.env);
  if (!config) {
    return new Response("The installer is not available yet.\n", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  return new Response(buildInstallScript(config), {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}
