import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Static export for GitHub Pages — the user site (AmnGrg0511.github.io
  // repo) serves from the root; no basePath. See AGENTS.md.
  output: "export",
  images: {
    unoptimized: true,
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
