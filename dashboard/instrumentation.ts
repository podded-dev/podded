import { getServerEnv } from "@/lib/server/env";

// Runs once when the server starts: fail fast with a clear message if configuration is missing.
export function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    getServerEnv();
  }
}
