import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { assertOperatorFilled } from "./lib/operator";

const nextConfig: NextConfig = {
  // Static files only: no server code, no database, no login. The result is the `out/` folder.
  output: "export",
  images: { unoptimized: true },
};

export default function config(phase: string): NextConfig {
  // A half-filled privacy statement or legal notice must never ship. CI builds set
  // ALLOW_UNFILLED_LEGAL=1 to check the build itself; the real (Cloudflare) build does not.
  // `next typegen` loads this config in the same phase, so only an actual `next build` is checked.
  const building = phase === PHASE_PRODUCTION_BUILD && process.argv.includes("build");
  if (building && process.env.ALLOW_UNFILLED_LEGAL !== "1") {
    assertOperatorFilled();
  }
  return nextConfig;
}
