// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The landing page at https://pdfoctopus.app. A static build: `bun run build` at the repo root
// puts it at the root of dist/ and the web app under dist/app/ (scripts/build-site.ts).

import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://pdfoctopus.app",
  // Port 5173 is the web app's (Tauri expects it there).
  server: { port: 4321 },
  build: { inlineStylesheets: "auto" },
  // The share pictures are drawn at build time with these, in Node (src/lib/og.ts).
  vite: { ssr: { external: ["@resvg/resvg-js", "satori"] } },
});
