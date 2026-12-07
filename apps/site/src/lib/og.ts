// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pictures that show when a page is shared in a chat or a post (Open Graph images). One per
// page, drawn at build time: 1200x630, the page's own headline on the left, a small picture of
// what the page is about on a violet panel on the right, and everything that matters inside a
// 60px margin so the crops that chat apps make leave it whole.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";

export const OG = { width: 1200, height: 630 } as const;

const require = createRequire(join(process.cwd(), "package.json"));
const font = (file: string) => readFileSync(require.resolve(`@fontsource/${file}`));
const fonts = [
  {
    name: "Outfit",
    data: font("outfit/files/outfit-latin-600-normal.woff"),
    weight: 600 as const,
    style: "normal" as const,
  },
  {
    name: "Inter",
    data: font("inter/files/inter-latin-400-normal.woff"),
    weight: 400 as const,
    style: "normal" as const,
  },
  {
    name: "Inter",
    data: font("inter/files/inter-latin-600-normal.woff"),
    weight: 600 as const,
    style: "normal" as const,
  },
  {
    name: "Mono",
    data: font("jetbrains-mono/files/jetbrains-mono-latin-500-normal.woff"),
    weight: 500 as const,
    style: "normal" as const,
  },
];

const VIOLET = "#6b3cf5";
const INK = "#111118";
const MUTE = "#6b6b7b";
const GREEN = "#17803d";

// A tiny element builder: satori takes React-shaped objects, and this keeps them readable.
type Node = { type: string; props: Record<string, unknown> };
type Child = Node | string;
function h(type: string, style: Record<string, unknown>, ...children: Child[]): Node {
  return { type, props: { style: { display: "flex", ...style }, children } };
}
function img(
  src: string,
  width: number,
  height: number,
  style: Record<string, unknown> = {},
): Node {
  return { type: "img", props: { src, width, height, style } };
}
const svg = (body: string, viewBox: string) =>
  `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`).toString("base64")}`;

const BODY =
  "M7 18.5a13 13 0 0 1 26 0V27C33 29.6 31.6 31.2 29.8 31.2C28.1 31.2 27.7 28.8 26.6 28.8C25.4 28.8 25 31.2 23.3 31.2C21.6 31.2 21.1 28.8 20 28.8C18.9 28.8 18.4 31.2 16.7 31.2C15 31.2 14.6 28.8 13.4 28.8C12.3 28.8 11.9 31.2 10.2 31.2C8.4 31.2 7 29.6 7 27z";
const octo = (color: string, eye: string) =>
  svg(
    `<path fill="${color}" d="${BODY}"/><circle cx="15.3" cy="19" r="2.7" fill="${eye}"/><circle cx="24.7" cy="19" r="2.7" fill="${eye}"/><circle cx="15.8" cy="19.4" r="1.25" fill="${color}"/><circle cx="25.2" cy="19.4" r="1.25" fill="${color}"/>`,
    "5 4 30 30",
  );
const tick = svg(
  `<path d="M3 8.5l3 3 7-7" fill="none" stroke="${GREEN}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`,
  "0 0 16 16",
);
const plus = svg(
  `<path d="M8 3v10M3 8h10" stroke="${INK}" stroke-width="1.8" stroke-linecap="round"/>`,
  "0 0 16 16",
);
const signature = svg(
  `<path fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M18 58c14-30 26-46 34-40 9 7-12 44-2 46 11 2 22-36 33-34 9 2-6 30 3 31 8 1 16-19 24-20 7-1 3 15 10 16 9 1 15-14 22-14 6 0 2 12 9 12 10 0 20-30 30-28 8 2-8 34 1 35 10 1 22-24 32-25 7 0 4 12 11 12 12 0 26-16 40-18 10-1 18 6 30 2 10-3 22-12 34-10"/>`,
  "0 0 400 80",
);

const card = (style: Record<string, unknown>, ...children: Child[]) =>
  h(
    "div",
    {
      flexDirection: "column",
      background: "#fff",
      borderRadius: 22,
      boxShadow: "0 24px 48px -24px rgba(17,17,24,0.45)",
      ...style,
    },
    ...children,
  );
const label = (text: string) => h("div", { fontSize: 18, color: MUTE }, text);
const chip = (text: string) =>
  h(
    "div",
    {
      padding: "10px 18px",
      borderRadius: 999,
      background: "#ece6ff",
      color: VIOLET,
      fontSize: 19,
      fontWeight: 600,
    },
    text,
  );

export interface Share {
  /** The headline, one line per entry. The last line can be violet. */
  lines: string[];
  accent?: boolean;
  sub: string;
  picture: "octopus" | "signature" | "guide" | "download" | "changelog" | "privacy";
  /** What the changelog picture lists. */
  items?: string[];
}

function picture(share: Share): Node {
  switch (share.picture) {
    case "octopus":
      return img(octo("#fff", VIOLET), 250, 250);
    case "signature":
      return card(
        { width: 360, padding: "26px 28px 24px", gap: 6 },
        label("Signature"),
        img(signature, 304, 61),
        h("div", { height: 2, background: "#d9d9e2", marginTop: 4 }),
        h(
          "div",
          { alignItems: "center", gap: 10, marginTop: 16, fontSize: 19 },
          img(tick, 22, 22),
          h("div", { color: GREEN, fontWeight: 600 }, "Signature intact."),
        ),
      );
    case "guide":
      return h(
        "div",
        { flexDirection: "column", gap: 14 },
        ...["Getting started", "Signing", "Forms", "Working offline"].map((t, i) =>
          card(
            {
              width: 340,
              padding: "22px 24px",
              borderRadius: 18,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              opacity: 1 - i * 0.12,
            },
            h("div", { fontFamily: "Outfit", fontSize: 24, color: INK }, t),
            img(plus, 20, 20),
          ),
        ),
      );
    case "download":
      return h(
        "div",
        { flexDirection: "column", alignItems: "center", gap: 30 },
        card(
          {
            width: 150,
            height: 150,
            borderRadius: 36,
            alignItems: "center",
            justifyContent: "center",
          },
          img(octo(VIOLET, "#fff"), 96, 96),
        ),
        h(
          "div",
          { flexWrap: "wrap", justifyContent: "center", gap: 10, width: 360 },
          ...["Windows", "Mac", "Linux", "iPhone", "Android", "Web"].map((t) =>
            h(
              "div",
              {
                padding: "10px 18px",
                borderRadius: 999,
                background: "rgba(255,255,255,0.16)",
                color: "#fff",
                fontSize: 19,
                fontWeight: 600,
              },
              t,
            ),
          ),
        ),
      );
    case "changelog":
      return card(
        { width: 360, padding: "26px 28px", gap: 16 },
        h(
          "div",
          { flexDirection: "column", gap: 4 },
          h(
            "div",
            { fontFamily: "Outfit", fontSize: 24, color: INK },
            "Coming in the first release",
          ),
          label("Not released yet"),
        ),
        h("div", { flexWrap: "wrap", gap: 8 }, ...(share.items ?? []).map(chip)),
      );
    case "privacy":
      return card(
        { width: 340, padding: "28px 30px", gap: 14, fontFamily: "Mono", fontSize: 22 },
        ...[
          ["uploaded:", "nothing"],
          ["account:", "none"],
          ["cost:", "free"],
        ].map(([k, v]) =>
          h(
            "div",
            { justifyContent: "space-between" },
            h("div", { color: MUTE }, k ?? ""),
            h("div", { color: GREEN }, v ?? ""),
          ),
        ),
      );
  }
}

export async function render(share: Share): Promise<Uint8Array<ArrayBuffer>> {
  const last = share.lines.length - 1;
  const tree = h(
    "div",
    {
      width: OG.width,
      height: OG.height,
      padding: 64,
      gap: 28,
      background: "#f4f4f7",
      fontFamily: "Inter",
      color: INK,
    },
    h(
      "div",
      {
        width: 580,
        height: 502,
        flexDirection: "column",
        justifyContent: "space-between",
        paddingTop: 6,
        paddingBottom: 4,
      },
      h(
        "div",
        { alignItems: "center", gap: 14, fontFamily: "Outfit", fontSize: 32, letterSpacing: -0.6 },
        img(octo(VIOLET, "#fff"), 44, 44),
        "PDFoctopus",
      ),
      h(
        "div",
        { flexDirection: "column" },
        h(
          "div",
          {
            flexDirection: "column",
            fontFamily: "Outfit",
            fontSize: 64,
            lineHeight: 1.05,
            letterSpacing: -2.4,
          },
          ...share.lines.map((line, i) =>
            h("div", { color: share.accent && i === last ? VIOLET : INK }, line),
          ),
        ),
        h(
          "div",
          { marginTop: 24, fontSize: 27, lineHeight: 1.4, color: MUTE, maxWidth: 520 },
          share.sub,
        ),
      ),
      h("div", { fontFamily: "Mono", fontSize: 22, color: MUTE }, "pdfoctopus.app"),
    ),
    h(
      "div",
      {
        width: 464,
        height: 502,
        borderRadius: 36,
        background: VIOLET,
        alignItems: "center",
        justifyContent: "center",
      },
      picture(share),
    ),
  );
  // biome-ignore lint/suspicious/noExplicitAny: satori's element type is React's, which this site doesn't use.
  const svgText = await satori(tree as any, { ...OG, fonts });
  return Uint8Array.from(
    new Resvg(svgText, { fitTo: { mode: "width", value: OG.width } }).render().asPng(),
  );
}
