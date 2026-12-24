// SPDX-License-Identifier: AGPL-3.0-or-later
// The list of pages for search engines.
import type { APIRoute } from "astro";
import { tools } from "../tools";

const paths = [
  "/",
  ...tools.map((t) => `/${t.slug}/`),
  "/use-cases/",
  "/guide/",
  "/download/",
  "/changelog/",
  "/privacy/",
  "/terms/",
  "/code-signing/",
  "/app/",
];

export const GET: APIRoute = ({ site }) => {
  const urls = paths.map((p) => `  <url><loc>${new URL(p, site)}</loc></url>`).join("\n");
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    { headers: { "Content-Type": "application/xml" } },
  );
};
