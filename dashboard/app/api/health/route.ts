// GET /api/health: liveness for the container and the load balancer. It checks nothing outside this
// process (no database call), and the body is fixed: no version, no configuration, no secret.
export async function GET(): Promise<Response> {
  return Response.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
