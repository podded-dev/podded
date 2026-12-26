import { type NextRequest } from "next/server";

import { decideRouteAccess } from "@/lib/supabase/route-access";
import { redirectWithCookies, updateSession } from "@/lib/supabase/session";

export async function proxy(request: NextRequest) {
  const { response, user } = await updateSession(request);
  const decision = decideRouteAccess(request.nextUrl.pathname, user !== null);

  if (decision.action === "redirect") {
    return redirectWithCookies(new URL(decision.to, request.url), response);
  }
  return response;
}

export const config = {
  matcher: [
    // Skip Next.js internals, static files, and the machine-facing routes: agents poll every
    // 30 to 60 seconds with their own key and never have a user session, so there is nothing
    // to refresh and no reason to call Supabase for them. The same for GitHub's webhook, the
    // sweep's timer, and the connect page's API, whose callers have a connect link and no account.
    "/((?!_next/static(?:/|$)|_next/image(?:/|$)|favicon\\.ico$|api/agent(?:/|$)|api/connect(?:/|$)|api/health(?:/|$)|api/github/webhook$|api/internal/sweep$|install\\.sh$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
