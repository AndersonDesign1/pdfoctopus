// SPDX-License-Identifier: AGPL-3.0-or-later
// One share picture per page, at /og/<page>.png (src/lib/og.ts draws them).
import type { APIRoute, GetStaticPaths } from "astro";
import changelog from "../../../../../CHANGELOG.md?raw";
import { summarize } from "../../lib/changelog";
import { render, type Share } from "../../lib/og";

const shares: Record<string, Share> = {
  home: {
    lines: ["Every PDF tool,", "on your own device."],
    accent: true,
    sub: "Free, open source, and nothing gets uploaded.",
    picture: "octopus",
  },
  "use-cases": {
    lines: ["Everyday paperwork,", "done on your device."],
    sub: "Leases, invoices, tax forms and more.",
    picture: "signature",
  },
  guide: {
    lines: ["User guide"],
    sub: "How to do everything in PDFoctopus, from opening a file to signing it.",
    picture: "guide",
  },
  download: {
    lines: ["Get PDFoctopus."],
    sub: "On the web, your computer and your phone. Free everywhere.",
    picture: "download",
  },
  changelog: {
    lines: ["Changelog"],
    sub: "What's new in PDFoctopus, newest first.",
    picture: "changelog",
    items:
      summarize(changelog)[0]
        ?.groups[0]?.items.filter((i) => i.length < 16)
        .slice(0, 5) ?? [],
  },
  privacy: {
    lines: ["Privacy"],
    sub: "Your PDFs never leave your device.",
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
