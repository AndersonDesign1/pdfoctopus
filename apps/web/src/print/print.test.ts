// SPDX-License-Identifier: AGPL-3.0-or-later

import type { PageSize, PrintPage } from "@pdfoctopus/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { layoutFor, sheetStyles } from "./printLayout";
import { printMessage, printPages } from "./printPages";
import { LONG_PRINT_DPI, MAX_JOB_BYTES, PRINT_DPI, printDpi } from "./printPlan";

/** What the frame was asked to do; it has no part in deciding anything. */
const frame = vi.hoisted(() => ({
  title: "",
  added: [] as number[],
  discarded: 0,
  prints: 0,
  opens: true,
}));

vi.mock("./printFrame", () => ({
  PrintFrame: {
    open: (title: string) => {
      frame.title = title;
      return Promise.resolve({
        add: (page: PrintPage) => {
          frame.added.push(page.page);
          return Promise.resolve();
        },
        print: () => {
          frame.prints++;
          return Promise.resolve(frame.opens);
        },
        discard: () => {
          frame.discarded++;
        },
      });
    },
  },
}));

const A4: PageSize = { width: 595.28, height: 841.89 };
const LETTER_WIDE: PageSize = { width: 792, height: 612 };

describe("printDpi", () => {
  const many = (length: number, size = A4) => Array.from({ length }, () => size);

  it("prints at 300 dpi", () => {
    expect(printDpi([A4], "named")).toBe(PRINT_DPI);
    expect(printDpi(many(300), "named")).toBe(PRINT_DPI);
    expect(printDpi(many(40), "fit")).toBe(PRINT_DPI);
  });

  it("draws a long document less sharply, but never too coarse to read", () => {
    const dpi = printDpi(many(500), "named");
    expect(dpi).toBeLessThan(PRINT_DPI);
    expect(dpi).toBeGreaterThan(200);
    expect(printDpi(many(50_000), "named")).toBe(LONG_PRINT_DPI);
  });

  it("asks for fewer pages where they'd all have to fit in memory", () => {
    expect(printDpi(many(180), "fit")).toBeGreaterThanOrEqual(LONG_PRINT_DPI);
    expect(() => printDpi(many(500), "fit")).toThrow(
      "That's too many pages to print at once here. Choose up to 183 at a time.",
    );
    expect(printDpi(many(183), "fit")).toBeGreaterThanOrEqual(LONG_PRINT_DPI);
  });

  it("counts a poster as no more than a page may take", () => {
    expect(printDpi(many(80, { width: 2384, height: 3370 }), "named")).toBe(PRINT_DPI);
  });
});

describe("the print layout", () => {
  it("knows the browsers that choose paper by page", () => {
    const chrome =
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
    const linuxApp =
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
    const iosChrome =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0 Mobile/15E148 Safari/604.1";
    expect(layoutFor(chrome)).toBe("named");
    expect(layoutFor(`${chrome} Edg/143.0.0.0`)).toBe("named");
    expect(
      layoutFor("Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0"),
    ).toBe("named");
    expect(layoutFor(linuxApp)).toBe("fit");
    expect(layoutFor(iosChrome)).toBe("fit");
    expect(layoutFor(`${chrome} Edg/143.0.0.0`, true)).toBe("paper");
    expect(layoutFor(linuxApp, true)).toBe("fit");
  });

  it("asks for one kind of paper per page size", () => {
    const { css, classes } = sheetStyles([A4, LETTER_WIDE, A4], "named");
    expect(classes).toEqual(["sheet tall size-0", "sheet wide size-1", "sheet tall size-0"]);
    expect(css.match(/@page/g)).toHaveLength(2);
    expect(css).toContain("@page size-0 { size: 595.28pt 841.89pt; margin: 0 }");
    expect(css).toContain("@page size-1 { size: 792pt 612pt; margin: 0 }");
  });

  it("asks only for a direction in the Windows app, so nothing is printed around the page", () => {
    const { css, classes } = sheetStyles([A4, LETTER_WIDE], "paper");
    expect(classes).toEqual(["sheet tall size-0", "sheet wide size-1"]);
    expect(css).toContain("@page tall { size: portrait; margin: 0 }");
    expect(css).toContain("@page wide { size: landscape; margin: 0 }");
    expect(css).not.toMatch(/size: \d/);
    expect(css).not.toContain("rotate");
    expect(css).toContain(".size-1 img { width: 792pt; height: 612pt }");
  });

  it("fits pages on the paper chosen where a page can't choose it", () => {
    const { css } = sheetStyles([A4, LETTER_WIDE], "fit");
    expect(css).not.toContain("size: 595");
    expect(css).toContain(".wide img { transform: translate(-50%, -50%) rotate(-90deg)");
    // A point is longer in WebKit's prints, so lengths are given shorter.
    expect(css).toContain(".size-1 img { width: 742.5pt; height: 573.75pt }");
  });
});

describe("printPages", () => {
  beforeEach(() => {
    Object.assign(frame, { title: "", added: [], discarded: 0, prints: 0, opens: true });
    vi.stubGlobal("navigator", { userAgent: "Chrome/143" });
  });

  const client = (bytes = 10) => ({
    printPage: vi.fn((page: number) =>
      Promise.resolve({
        page,
        bytes: { byteLength: bytes } as Uint8Array,
        mime: "image/png" as const,
        ...A4,
      }),
    ),
  });
  const job = { pages: [2, 0], sizes: [A4, A4, A4], fileName: "report.pdf" };

  it("draws the pages in order, says how far it is, and prints them", async () => {
    const pdf = client();
    const progress: string[] = [];
    const result = await printPages({
      ...job,
      client: pdf,
      onProgress: (done, total) => progress.push(`${done}/${total}`),
    });
    expect(result).toBe("opened");
    expect(pdf.printPage.mock.calls).toEqual([
      [2, PRINT_DPI],
      [0, PRINT_DPI],
    ]);
    expect(frame).toMatchObject({ title: "report.pdf", added: [2, 0], prints: 1, discarded: 0 });
    expect(progress).toEqual(["0/2", "1/2", "2/2"]);
  });

  it("stops between pages, and leaves nothing behind", async () => {
    const abort = new AbortController();
    const result = await printPages({
      ...job,
      client: client(),
      signal: abort.signal,
      onProgress: (done) => done === 1 && abort.abort(),
    });
    expect(result).toBe("stopped");
    expect(frame).toMatchObject({ added: [2], prints: 0, discarded: 1 });
  });

  it("clears up when a page can't be drawn", async () => {
    const pdf = { printPage: () => Promise.reject(new Error("Page 3 is damaged")) };
    await expect(printPages({ ...job, client: pdf })).rejects.toThrow("Page 3 is damaged");
    expect(frame).toMatchObject({ prints: 0, discarded: 1 });
  });

  it("asks for fewer pages when there's too much to hold", async () => {
    await expect(printPages({ ...job, client: client(MAX_JOB_BYTES) })).rejects.toThrow(
      "Choose fewer pages",
    );
    expect(frame).toMatchObject({ prints: 0, discarded: 1 });
  });

  it("refuses to print nothing", async () => {
    await expect(printPages({ ...job, client: client(), pages: [] })).rejects.toThrow(
      "Choose at least one page",
    );
  });

  it("says when no print window opened", async () => {
    frame.opens = false;
    const result = await printPages({ ...job, client: client() });
    expect(printMessage(result)).toMatch(/^The print window didn't open here\./);
    expect(printMessage("opened")).toBeNull();
  });
});
