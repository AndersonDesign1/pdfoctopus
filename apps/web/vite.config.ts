// SPDX-License-Identifier: AGPL-3.0-or-later

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vite";

// Size of MuPDF's .wasm file, so the loading bar can show real progress even when the
// server compresses the file (and so sends no usable Content-Length).
const requireFromCore = createRequire(new URL("../../packages/core/package.json", import.meta.url));
const mupdfWasm = join(dirname(requireFromCore.resolve("mupdf")), "mupdf-wasm.wasm");

/**
 * Writes the list of built files into dist/sw.js so the service worker can cache the whole
 * app on install and delete files from older versions. Reads the output folder after the
 * build, so files from the worker sub-build (including MuPDF's .wasm) are included.
 */
function serviceWorkerPrecache(): Plugin {
  let outDir = "";
  let base = "/";
  return {
    name: "pdfoctopus:sw-precache",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      base = config.base;
    },
    closeBundle() {
      // Everything but the CJK fallback font, which is read only for a PDF that needs it
      // (packages/core/src/cjkFallback.ts), and cached then: most people never need it. A new
      // version keeps it if an earlier one had cached it (KEEP in sw.js).
      const optional = (name: string) => /^DroidSansFallback-[\w-]*\.ttf$/.test(name);
      const names = readdirSync(join(outDir, "assets"));
      const assets = names.filter((name) => !optional(name)).map((n) => `${base}assets/${n}`);
      const keep = names.filter(optional).map((name) => `${base}assets/${name}`);
      // Top-level public files (e.g. the favicon). The page itself is cached as the app base.
      const skip = new Set(["index.html", "sw.js", "_headers", "assets"]);
      const publicFiles = readdirSync(outDir)
        .filter((name) => !skip.has(name))
        .map((name) => `${base}${name}`);
      const swPath = join(outDir, "sw.js");
      const listMarker = '/* __PRECACHE__ */ ["/"]';
      const keepMarker = "/* __KEEP__ */ []";
      const versionMarker = '/* __VERSION__ */ "dev"';
      let sw = readFileSync(swPath, "utf8");
      for (const marker of [listMarker, keepMarker, versionMarker]) {
        if (!sw.includes(marker)) {
          throw new Error(`sw.js is missing the ${marker} marker`);
        }
      }
      sw = sw.replace(listMarker, JSON.stringify([base, ...publicFiles.sort(), ...assets.sort()]));
      sw = sw.replace(keepMarker, JSON.stringify(keep.sort()));
      // Any change to the worker or the file list gives a new version, and so a new cache.
      const version = createHash("sha256").update(sw).digest("hex").slice(0, 12);
      writeFileSync(swPath, sw.replace(versionMarker, JSON.stringify(version)));
    },
  };
}

/**
 * Lets the browser start downloading the PDF engine (the worker's scripts and MuPDF's .wasm)
 * while the page itself loads, instead of one file after another once the app has started:
 * the worker only finds out it needs the engine script, then MuPDF's script, then the .wasm,
 * as each arrives. The hints go in index.html as `<link rel="prefetch">`, which fills the HTTP
 * cache the worker's own requests then use. That needs the files to be cacheable without
 * asking the server again (public/_headers: a year, immutable); where they aren't, such as
 * `vite preview`, the browser downloads them twice. Prefetch, not preload: preloads are for
 * the page itself, and Chrome warns about any the page doesn't use. Fails the build if the
 * files can't be found, so the hints can't quietly stop.
 */
function engineHints(): Plugin {
  let base = "/";
  return {
    name: "pdfoctopus:engine-hints",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const bundle = ctx.bundle;
        if (!bundle) {
          return html;
        }
        const names = Object.keys(bundle);
        const only = (pattern: RegExp, what: string) => {
          const found = names.filter((name) => pattern.test(name));
          if (found.length !== 1) {
            throw new Error(`engine hints: expected one ${what}, found ${found.length}`);
          }
          return found[0] as string;
        };
        const source = (name: string) => {
          const output = bundle[name];
          if (!output) {
            throw new Error(`engine hints: ${name} isn't in the build`);
          }
          if (output.type === "chunk") {
            return output.code;
          }
          return typeof output.source === "string"
            ? output.source
            : new TextDecoder().decode(output.source);
        };
        // The worker's scripts are files of their own (the worker is built separately). Follow
        // its static imports, and its dynamic import of the engine (not rarely used parts).
        const worker = only(/^assets\/worker-[\w-]*\.js$/, "worker script");
        const scripts = new Set<string>();
        const visit = (name: string) => {
          if (scripts.has(name)) {
            return;
          }
          scripts.add(name);
          for (const m of source(name).matchAll(
            /(import\(|from|import)\s*["'`]\.\/([\w.-]+\.js)["'`]/g,
          )) {
            const dynamic = m[1] === "import(";
            const file = m[2] as string;
            if (!dynamic || /^engine-/.test(file)) {
              visit(`assets/${file}`);
            }
          }
        };
        visit(worker);
        if (![...scripts].some((name) => /^assets\/engine-/.test(name))) {
          throw new Error("engine hints: the worker doesn't import the engine any more");
        }
        const wasm = only(/^assets\/mupdf-wasm-[\w-]*\.wasm$/, "MuPDF .wasm file");
        const links = [...scripts, wasm]
          .map((name) => `<link rel="prefetch" href="${base}${name}" />`)
          .join("\n    ");
        return html.replace("</head>", `  ${links}\n  </head>`);
      },
    },
  };
}

export default defineConfig({
  // Where the app is served from. "/" for the desktop app, development and the browser tests;
  // "/app/" on pdfoctopus.app, where the landing page has the root (scripts/build-site.ts).
  base: process.env.PDFOCTOPUS_BASE ?? "/",
  plugins: [react(), serviceWorkerPrecache(), engineHints()],
  // Tauri expects a fixed port and must see Rust errors in the terminal.
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  worker: { format: "es" },
  build: { target: "es2022" },
  define: { __MUPDF_WASM_SIZE__: JSON.stringify(statSync(mupdfWasm).size) },
  // MuPDF loads its own .wasm file at runtime; don't let Vite pre-bundle it.
  optimizeDeps: { exclude: ["mupdf"] },
});
