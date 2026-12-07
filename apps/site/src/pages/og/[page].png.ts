// SPDX-License-Identifier: AGPL-3.0-or-later
// One share picture per page, at /og/<page>.png (src/lib/og.ts draws them).
import type { APIRoute, GetStaticPaths } from "astro";
import { render, type Share } from "../../lib/og";

const shares: Record<string, Share> = {
  home: {
    lines: ["Every PDF tool,", "on your own device."],
    accent: true,
    picture: "octopus",
  },
  "use-cases": {
    lines: ["Everyday paperwork,", "done on your device."],
    picture: "signature",
  },
  guide: {
    lines: ["User guide"],
    picture: "guide",
  },
  download: {
    lines: ["Get PDFoctopus."],
    picture: "download",
  },
  changelog: {
    lines: ["Changelog"],
    picture: "changelog",
  },
  privacy: {
    lines: ["Privacy"],
    picture: "privacy",
  },
};

export const getStaticPaths = (() =>
  Object.keys(shares).map((page) => ({ params: { page } }))) satisfies GetStaticPaths;

export const GET: APIRoute = async ({ params }) => {
  const share = shares[params.page ?? ""];
  if (!share) return new Response(null, { status: 404 });
  return new Response(await render(share), { headers: { "Content-Type": "image/png" } });
};
