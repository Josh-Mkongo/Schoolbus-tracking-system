import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: {
    // This project is nested inside a workspace with other lockfiles. Pinning
    // the root keeps production builds deterministic and warning-free.
    root: __dirname,
  },
};

export default nextConfig;
