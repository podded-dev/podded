import { createMDX } from "fumadocs-mdx/next";
import type { NextConfig } from "next";

const withMDX = createMDX();

const nextConfig: NextConfig = {
  // Static files only, like the website: the result is the `out/` folder, servable with no server.
  output: "export",
  images: { unoptimized: true },
  reactStrictMode: true,
};

export default withMDX(nextConfig);
