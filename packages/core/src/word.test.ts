// SPDX-License-Identifier: AGPL-3.0-or-later
//
// PDF to Word and OpenDocument with MuPDF's writer (word.ts): real conversions of the test
// files, pictures, and the package fixes.

import { readFileSync } from "node:fs";
import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { READING_TOOLS } from "./scripts";
import type { WordFormat } from "./word";
import {
  addPictureSizes,
  breaksOutsideText,
  fixFrameSizes,
  MAX_IMAGE_PIXELS,
  MAX_PICTURE_POINTS,
  pictureAsPng,
  pictureSize,
  pictureSizeOnPage,
  pngSize,
  tidyWordPackage,
  WordWriter,
  wholeFontSizes,
  withoutWordMarkup,
} from "./word";
import { readingOrder, rightToLeftWord } from "./wordRtl";
import { inflatePart, readZip, zipFiles } from "./zip";

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`../../../fixtures/${name}`, import.meta.url)));
}

async function convert(pdf: Uint8Array, format: WordFormat): Promise<Uint8Array> {
  const writer = new WordWriter(pdf, format, READING_TOOLS);
  try {
    while (writer.pagesDone < writer.pageCount) {
      writer.writePage();
    }
    return await writer.finish();
  } finally {
    writer.destroy();
  }
}

describe("ligatures", () => {
  // LaTeX draws "ff" as one glyph, whose second letter used to leave a gap: "diff erence".
  it.each(["004-pdflatex-4-pages_pdflatex-4-pages", "006-pdflatex-outline_pdflatex-outline"])(
    "leave no gap inside words: %s",
    async (name) => {
      const pkg = await convert(fixture(`third-party/py-pdf/${name}.pdf`), "docx");
      const text = (await part(pkg, "word/document.xml")).replace(/<[^>]+>/g, "");
      expect(text).toContain("difference");
      expect(text).not.toContain("diff erence");
    },
  );
});

async function part(pkg: Uint8Array, name: string): Promise<string> {
  const found = readZip(pkg).find((p) => p.name === name);
  if (!found) {
    throw new Error(`no ${name}`);
  }
  return new TextDecoder().decode(await inflatePart(found));
}

/**
 * What's wrong with an XML part, or undefined: tags that don't match, a prefix that isn't
 * declared, an attribute given twice, or a stray `<` or `&`. Not a full parser, but there's
 * none in the test environment, and these are the faults a writer like MuPDF's can make.
 */
function xmlFault(xml: string): string | undefined {
  const strayText = (text: string) =>
    /<|&(?!(?:#\d+|#x[\da-fA-F]+|lt|gt|amp|quot|apos);)/.test(text);
  const open: { name: string; prefixes: Set<string> }[] = [];
  let roots = 0;
  let at = 0;
  const tags =
    /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<(\/?)([\w.-]+(?::[\w.-]+)?)((?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g;
  for (const tag of xml.matchAll(tags)) {
    const between = xml.slice(at, tag.index);
    if (strayText(between)) {
      return `stray < or & in: ${between.slice(0, 80)}`;
    }
    if (open.length === 0 && between.replace("\ufeff", "").trim()) {
      return "text outside the root";
    }
    at = tag.index + tag[0].length;
    const [whole, closing, name, attributes = "", empty] = tag;
    if (name === undefined) {
      continue; // a declaration or comment
    }
    if (closing) {
      if (attributes || empty) {
        return `bad closing tag ${whole}`;
      }
      const last = open.pop();
      if (last?.name !== name) {
        return `</${name}> closes <${last?.name}>`;
      }
      continue;
    }
    if (open.length === 0 && ++roots > 1) {
      return "more than one root";
    }
    const names: string[] = [];
    const prefixes = new Set(open.at(-1)?.prefixes ?? ["xml"]);
    for (const [, attribute = "", value = ""] of attributes.matchAll(
      /([\w.:-]+)\s*=\s*("[^"]*"|'[^']*')/g,
    )) {
      if (names.includes(attribute)) {
        return `${attribute} given twice in ${whole}`;
      }
      if (strayText(value)) {
        return `stray & in ${whole}`;
      }
      names.push(attribute);
      if (attribute.startsWith("xmlns:")) {
        prefixes.add(attribute.slice(6));
      }
    }
    for (const used of [name, ...names]) {
      const prefix = used.includes(":") ? used.slice(0, used.indexOf(":")) : undefined;
      if (prefix !== undefined && prefix !== "xmlns" && !prefixes.has(prefix)) {
        return `undeclared prefix in ${used}`;
      }
    }
    if (!empty) {
      open.push({ name, prefixes });
    }
  }
  if (xml.slice(at).trim()) {
    return `not XML: ${xml.slice(at, at + 80)}`;
  }
  if (open.length > 0) {
    return `<${open.at(-1)?.name}> isn't closed`;
  }
  return roots === 1 ? undefined : "no root";
}

describe("PDF to Word", () => {
  it("makes a Word document with the text, in order, and whole font sizes", async () => {
    const docx = await convert(fixture("generated/contract-chromium.pdf"), "docx");
    const names = readZip(docx).map((p) => p.name);
    expect(names).toContain("[Content_Types].xml");
    expect(names).toContain("word/document.xml");
    const text = await part(docx, "word/document.xml");
    const words = text.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(words).toContain("SERVICES AGREEMENT");
    expect(words.indexOf("1. Services")).toBeGreaterThan(words.indexOf("Tailspin Toys Inc."));
    expect(text).toMatch(/<w:sz w:val="\d+"/);
    expect(text).not.toMatch(/<w:sz(Cs)? w:val="[\d]+\.[\d]+"/);
  });

  it("makes an OpenDocument file with its mimetype first and uncompressed", async () => {
    const odt = await convert(fixture("generated/contract-chromium.pdf"), "odt");
    expect(new TextDecoder().decode(odt.subarray(30, 38))).toBe("mimetype");
    const [first] = readZip(odt);
    expect(first?.name).toBe("mimetype");
    expect(first?.method).toBe(0);
    expect(new TextDecoder().decode(first?.data)).toBe("application/vnd.oasis.opendocument.text");
    expect(await part(odt, "content.xml")).toContain("<office:text");
  });

  it("passes pictures on as PNG, which Word can show", async () => {
    const docx = await convert(fixture("generated/scanned-invoice.pdf"), "docx");
    const media = readZip(docx).filter((p) => p.name.startsWith("word/media/"));
    expect(media.length).toBeGreaterThan(0);
    for (const picture of media) {
      expect(picture.name).toMatch(/\.png$/);
      const bytes = await inflatePart(picture);
      expect([...bytes.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]); // "PNG"
    }
    // The scan fills its 607.2 × 850.56 point page, which is more than a page's text area:
    // it gets its own shape, as large as fits (12,700 EMU a point). MuPDF's writer leaves the
    // size out.
    const text = await part(docx, "word/document.xml");
    const extent = /<wp:extent cx="(\d+)" cy="(\d+)"\/>/.exec(text);
    const [w, h] = [Number(extent?.[1]) / 12_700, Number(extent?.[2]) / 12_700];
    expect(Math.max(w / MAX_PICTURE_POINTS[0], h / MAX_PICTURE_POINTS[1])).toBeCloseTo(1, 3);
    expect(w / h).toBeCloseTo(607.2 / 850.56, 2);
    expect(text).toContain(`<a:ext cx="${extent?.[1]}" cy="${extent?.[2]}"/>`);
  });

  it("gives an OpenDocument picture its size, not its pixels as points", async () => {
    const odt = await convert(fixture("generated/scanned-invoice.pdf"), "odt");
    const text = await part(odt, "content.xml");
    const frame = /<draw:frame\b[^>]*svg:width="([\d.]+)pt"[^>]*svg:height="([\d.]+)pt"/.exec(text);
    const [w, h] = [Number(frame?.[1]), Number(frame?.[2])];
    expect(w).toBeCloseTo(MAX_PICTURE_POINTS[0], 1);
    expect(h).toBeLessThanOrEqual(MAX_PICTURE_POINTS[1]);
    expect(w / h).toBeCloseTo(607.2 / 850.56, 2);
  });

  it.each(
    ["contract-chromium", "contract-libreoffice", "invoice", "scanned-invoice"].flatMap((name) => [
      [name, "docx"] as const,
      [name, "odt"] as const,
    ]),
  )("writes only valid XML: %s as %s", async (name, format) => {
    const parts = readZip(await convert(fixture(`generated/${name}.pdf`), format));
    const xml = parts.filter((p) => /\.(xml|rels|rdf)$/.test(p.name));
    expect(xml.length).toBeGreaterThan(3);
    const faults: string[] = [];
    for (const p of xml) {
      const fault = xmlFault(new TextDecoder().decode(await inflatePart(p)));
      if (fault) {
        faults.push(`${p.name}: ${fault}`);
      }
    }
    expect(faults).toEqual([]);
  });

  it("keeps line breaks and alignment in an OpenDocument file", async () => {
    const odt = await convert(fixture("generated/invoice.pdf"), "odt");
    const text = await part(odt, "content.xml");
    expect(text).toContain("<text:line-break/>");
    expect(text).toContain('<text:p text:style-name="align.right">');
    const [styles, after] = text.split("</office:automatic-styles>");
    expect(styles).toMatch(
      /<style:style style:name="align\.right"[^>]*><[^>]*fo:text-align="right"/,
    );
    expect(styles).toContain('style:name="extract.table"');
    expect(after).toMatch(/^\s*<office:body>/);
  });

  it("puts line breaks beside the text in a Word file, never inside it", async () => {
    for (const name of ["generated/contract-chromium.pdf", "generated/arabic-text.pdf"]) {
      const xml = await part(await convert(fixture(name), "docx"), "word/document.xml");
      expect(xmlFault(xml)).toBeUndefined();
      expect(xml).toContain("</w:t><w:br/>");
      // Only text inside a text tag.
      expect(xml.match(/<w:t(?:\s[^>]*)?>[^<]*<(?!\/w:t>)/g)).toBeNull();
    }
  });

  it("refuses a PDF that's still locked", () => {
    expect(
      () => new WordWriter(fixture("generated/encrypted-aes256.pdf"), "docx", READING_TOOLS),
    ).toThrow(expect.objectContaining({ code: "password" }));
  });
});

describe("pictures", () => {
  it("are drawn at their own size up to the limit", () => {
    expect(pictureSize(0, 10)).toBeUndefined();
    expect(pictureSize(10, 0)).toBeUndefined();
    expect(pictureSize(2550, 3300)).toEqual([2550, 3300]);
    const [w, h] = pictureSize(20_000, 10_000) as [number, number];
    expect(w * h).toBeLessThanOrEqual(MAX_IMAGE_PIXELS);
    expect(Math.abs(w / h - 2)).toBeLessThan(0.01);
    expect(pictureSize(100_000_000, 1)).toEqual([MAX_IMAGE_PIXELS, 1]);
    expect(pictureSize(1, 2 ** 32)).toEqual([1, MAX_IMAGE_PIXELS]);
    for (const [width, height] of [
      [2 ** 32, 2 ** 32],
      [2 ** 32, 2],
      [7, 2 ** 32],
    ] as const) {
      const [sw, sh] = pictureSize(width, height) as [number, number];
      expect(sw >= 1 && sh >= 1).toBe(true);
      expect(sw * sh).toBeLessThanOrEqual(MAX_IMAGE_PIXELS);
    }
  });

  it("stay the right way up", () => {
    const source = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, 3, 4], false);
    source.clear(255);
    source.getPixels().fill(0, 0, 3); // the top row black
    const image = new mupdf.Image(source);
    const png = pictureAsPng(3, 4, true, (device, unit) => device.fillImage(image, unit, 1));
    const drawn = new mupdf.Image(png).toPixmap();
    expect([drawn.getWidth(), drawn.getHeight(), drawn.getNumberOfComponents()]).toEqual([3, 4, 1]);
    const stride = drawn.getStride();
    const row = (y: number) => [...drawn.getPixels().subarray(y * stride, y * stride + 3)];
    expect(row(0)).toEqual([0, 0, 0]);
    expect(row(3)).toEqual([255, 255, 255]);
  });
});

describe("the package fixes", () => {
  it("give pictures the size their PNG says, or 96 pixels an inch", () => {
    const placed = pictureAsPng(300, 150, false, () => {}, [72, 36]); // 1 × 0.5 inch
    const size = pngSize(placed);
    expect([size.w, size.h]).toEqual([300, 150]);
    expect(size.ppmX / 39.37).toBeCloseTo(300, 0);
    expect(size.ppmY / 39.37).toBeCloseTo(300, 0);
    expect(pngSize(pictureAsPng(10, 10, true, () => {})).ppmX).toBe(3780); // MuPDF: 96 dpi
    // A tiny picture stretched over a large area keeps its size: less than one dot an inch.
    const [sw, sh] = pictureSizeOnPage(pngSize(pictureAsPng(1, 1, true, () => {}, [200, 100])));
    expect(Math.abs(sw / 200 - 1)).toBeLessThan(0.04);
    expect(Math.abs(sh / 100 - 1)).toBeLessThan(0.04);
    expect(() => pngSize(new Uint8Array(30))).toThrow();
    expect(pictureSizeOnPage(size)).toEqual([expect.closeTo(72, 1), expect.closeTo(36, 1)]);
    // 96 dpi when the PNG doesn't say; and too large for a page: as large as fits.
    expect(pictureSizeOnPage({ w: 96, h: 192, ppmX: 0, ppmY: 0 })).toEqual([72, 144]);
    const [w, h] = pictureSizeOnPage({ w: 9600, h: 4800, ppmX: 0, ppmY: 0 });
    expect([w, h]).toEqual([MAX_PICTURE_POINTS[0], MAX_PICTURE_POINTS[0] / 2]);

    const inline = (id: string, extra = "") =>
      `<wp:inline distT="0">${extra}<a:blip r:embed="${id}"><a:extLst><a:ext uri="x"/></a:extLst></a:blip><a:xfrm><a:off x="0" y="0"/></a:xfrm></wp:inline>`;
    const sizes = new Map<string, [number, number]>([["rId1", [72, 36]]]);
    expect(addPictureSizes(inline("rId1"), sizes)).toBe(
      '<wp:inline distT="0"><wp:extent cx="914400" cy="457200"/><a:blip r:embed="rId1"><a:extLst><a:ext uri="x"/></a:extLst></a:blip><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="457200"/></a:xfrm></wp:inline>',
    );
    // Already sized, or not a picture it knows: left alone.
    const sized = inline("rId1", '<wp:extent cx="1" cy="1"/>');
    expect(addPictureSizes(sized, sizes)).toBe(sized);
    expect(addPictureSizes(inline("rId2"), sizes)).toBe(inline("rId2"));

    const frame = (href: string) =>
      `<draw:frame draw:name="Picture" svg:width="17.569444in" svg:height="24.611111in">\n<draw:image xlink:href="${href}" xlink:type="simple"/></draw:frame>`;
    const pictures = new Map<string, [number, number]>([["Pictures/a.png", [450.25, 630.333]]]);
    expect(fixFrameSizes(frame("Pictures/a.png"), pictures)).toBe(
      frame("Pictures/a.png").replace(
        '17.569444in" svg:height="24.611111in',
        '450.25pt" svg:height="630.33pt',
      ),
    );
    expect(fixFrameSizes(frame("Pictures/b.png"), pictures)).toBe(frame("Pictures/b.png"));
  });

  it("turn Word's markup in an OpenDocument text into OpenDocument's", () => {
    const doc = (styles: string, after: string, body: string) =>
      `<office:automatic-styles>${styles}</office:automatic-styles>${after}<office:text>${body}</office:text>`;
    const align = (name: string) =>
      `<style:style style:name="align.${name}" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:text-align="${name}"/></style:style>`;
    const jc = (value: string) => `<w:pPr><w:jc w:val="${value}"/></w:pPr>`;
    const table = '<style:style style:name="extract.table" style:family="table"/>';
    expect(
      withoutWordMarkup(
        doc(
          "",
          table,
          `<text:p>${jc("both")}a<w:br/>b</text:p><text:p>${jc("both")}c</text:p><text:p>${jc("center")}d</text:p>`,
        ),
      ),
    ).toBe(
      doc(
        `${table}${align("justify")}${align("center")}`,
        "",
        '<text:p text:style-name="align.justify">a<text:line-break/>b</text:p><text:p text:style-name="align.justify">c</text:p><text:p text:style-name="align.center">d</text:p>',
      ),
    );
    // An alignment it doesn't know, and other Word tags: left out, but not the text in them.
    expect(withoutWordMarkup(`<text:p>${jc("odd")}<w:r w:x="1">a</w:r></text:p>`)).toBe(
      "<text:p>a</text:p>",
    );
    // Text that only looks like Word's markup is the document's own.
    const lookalike = doc("", "", "<text:p>&lt;w:br/&gt; &lt;w:pPr&gt; w:jc &lt;w:b></text:p>");
    expect(withoutWordMarkup(lookalike)).toBe(lookalike);
  });

  it("make font sizes whole half points, and leave everything else", () => {
    expect(wholeFontSizes('<w:sz w:val="39.980000"/><w:szCs w:val="23.4"/>')).toBe(
      '<w:sz w:val="40"/><w:szCs w:val="23"/>',
    );
    expect(wholeFontSizes('<w:sz w:val="24"/><w:sz w:val="big"/><w:size w:val="1.5"/>')).toBe(
      '<w:sz w:val="24"/><w:sz w:val="big"/><w:size w:val="1.5"/>',
    );
    expect(wholeFontSizes('<w:sz w:val="0.2"/><w:sz w:val="99999.5"/>')).toBe(
      '<w:sz w:val="1"/><w:sz w:val="3276"/>',
    );
  });

  it("move line breaks out of the text, and leave everything else", () => {
    const t = '<w:t xml:space="preserve">';
    expect(breaksOutsideText(`<w:r>${t}one <w:br/>two</w:t></w:r>`)).toBe(
      `<w:r>${t}one </w:t><w:br/>${t}two</w:t></w:r>`,
    );
    expect(breaksOutsideText(`<w:r>${t}<w:br/>a<w:br/><w:br/></w:t></w:r>`)).toBe(
      `<w:r><w:br/>${t}a</w:t><w:br/><w:br/></w:r>`,
    );
    const same = `<w:tbl><w:tr/></w:tbl><w:r>${t}&lt;w:br/&gt;</w:t></w:r><w:r><w:br/><w:t>b</w:t></w:r>`;
    expect(breaksOutsideText(same)).toBe(same);
  });

  it("refuse a package without its text part, or that isn't a package", async () => {
    const empty = zipFiles([{ name: "other.xml", bytes: new Uint8Array(1) }]);
    await expect(tidyWordPackage(empty, "docx")).rejects.toMatchObject({ code: "failed" });
    await expect(tidyWordPackage(new Uint8Array(100), "odt")).rejects.toMatchObject({
      code: "failed",
    });
  });
});

describe("Hebrew and Arabic", () => {
  /** The lines of a document's text, as typed. */
  async function lines(name: string, format: WordFormat): Promise<string[]> {
    const pkg = await convert(fixture(name), format);
    const xml = await part(pkg, format === "docx" ? "word/document.xml" : "content.xml");
    expect(xmlFault(xml)).toBeUndefined();
    return xml
      .replace(/<(?:w:br|text:line-break)\/>|<\/(?:w|text):p>/g, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&#x([\da-f]+);/gi, (_whole, hex: string) =>
        String.fromCodePoint(Number.parseInt(hex, 16)),
      )
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }

  it.each(["docx", "odt"] as const)("writes Arabic the way it's read (%s)", async (format) => {
    const page = [
      "فاتورة",
      "شكرا لكم على طلبكم",
      "رقم الفاتورة 142",
      "مع السلام",
      "نحن نشكركم على ثقتكم بنا ونتمنى",
      "أن تكون الخدمة قد نالت رضاكم",
      "الكامل هذه المرة",
    ];
    // Page 1's letters are given as their joined shapes, page 2's as plain letters.
    expect(await lines("generated/arabic-text.pdf", format)).toEqual([...page, ...page]);
  });

  it.each(["docx", "odt"] as const)(
    "writes Hebrew the way it's read, with numbers and punctuation in place (%s)",
    async (format) => {
      const text = await lines("generated/hebrew-text.pdf", format);
      expect(text.slice(0, 4)).toEqual([
        "חשבונית מס",
        "לכבוד חברת דוגמה בע״מ",
        "מספר חשבונית: INV-2026-0142",
        "סכום לתשלום 1,250 ש״ח עד 3 בדצמבר",
      ]);
      expect(text).toContain("לעזור. מסמך זה נועד לבדיקות בלבד.");
    },
  );

  it("marks their paragraphs as read from right to left, and no others", async () => {
    const pdf = fixture("generated/hebrew-text.pdf");
    const docx = await part(await convert(pdf, "docx"), "word/document.xml");
    expect(docx).toContain("<w:pPr><w:bidi/>");
    expect(docx).toMatch(/<w:rFonts [^>]*w:cs="[^"]+"\/>(?:(?!<\/w:rPr>).)*<w:rtl\/><\/w:rPr>/);
    const odt = await part(await convert(pdf, "odt"), "content.xml");
    expect(odt).toMatch(/<text:p text:style-name="rtl\.\w+">/);
    expect(odt).toContain('style:writing-mode="rl-tb"');
    expect(odt).toContain("style:font-size-complex=");
    const english = fixture("generated/contract-chromium.pdf");
    expect(await part(await convert(english, "docx"), "word/document.xml")).not.toMatch(
      /<w:(bidi|rtl)\/>/,
    );
    expect(await part(await convert(english, "odt"), "content.xml")).not.toContain("rl-tb");
  });

  it("swaps Word's left and right in a paragraph read from right to left", () => {
    const paragraph = (text: string) =>
      `<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
    expect(rightToLeftWord(paragraph("שלום"))).toBe(
      '<w:p><w:pPr><w:bidi/><w:jc w:val="left"/></w:pPr><w:r><w:rPr><w:b/><w:bCs/><w:rtl/></w:rPr><w:t>שלום</w:t></w:r></w:p>',
    );
    expect(rightToLeftWord(paragraph("Hello"))).toBe(paragraph("Hello"));
  });

  it("turns only the Hebrew round in an English line, and copes with any text", () => {
    const read = (visual: string) => readingOrder([...visual], READING_TOOLS).chars.join("");
    expect(read("The word םולש means peace")).toBe("The word שלום means peace");
    expect(read("(םולש) 12.5 רפסמ")).toBe("מספר 12.5 (שלום)");
    expect(read("Hello")).toBe("Hello");
    expect(read("")).toBe("");
  });
});
