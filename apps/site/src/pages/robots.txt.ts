// SPDX-License-Identifier: AGPL-3.0-or-later
// Every page may be crawled; the sitemap lists them.
import type { APIRoute } from "astro";

export const GET: APIRoute = ({ site }) =>
  new Response(`User-agent: *\nAllow: /\n\nSitemap: ${new URL("/sitemap.xml", site)}\n`, {
    headers: { "Content-Type": "text/plain" },
  });
