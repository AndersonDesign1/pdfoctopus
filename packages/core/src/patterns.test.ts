// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { PatternKind } from "./patterns";
import { findPatternMatches, ibanValid, luhnValid } from "./patterns";

/** The matched strings of one pattern in some text. */
function found(kind: PatternKind, text: string): string[] {
  return findPatternMatches(kind, text).map((m) => text.slice(m.start, m.end));
}

describe("luhnValid and ibanValid", () => {
  it("accept real test numbers", () => {
    expect(luhnValid("4111111111111111")).toBe(true);
    expect(luhnValid("378282246310005")).toBe(true);
    expect(ibanValid("GB82 WEST 1234 5698 7654 32")).toBe(true);
    expect(ibanValid("DE89370400440532013000")).toBe(true);
  });
  it("reject a changed digit, a wrong length or an unknown country", () => {
    expect(luhnValid("4111111111111112")).toBe(false);
    expect(luhnValid("41x1")).toBe(false);
    expect(ibanValid("GB82 WEST 1234 5698 7654 33")).toBe(false);
    expect(ibanValid("GB82 WEST 1234 5698 7654 3")).toBe(false);
    expect(ibanValid("XX82 WEST 1234 5698 7654 32")).toBe(false);
  });
});

describe("email", () => {
  it("finds addresses, not the punctuation around them", () => {
    expect(
      found("email", "Write to jane.doe+news@mail.example.co.uk, or (bob_1@test.org). Thanks."),
    ).toEqual(["jane.doe+news@mail.example.co.uk", "bob_1@test.org"]);
  });
  it("leaves near misses alone", () => {
    expect(
      found("email", "no at sign.com, user@localhost, @handle, a@b, x@.com, a..b@c.com"),
    ).toEqual([]);
  });
});

describe("phone", () => {
  it("finds common national and international forms", () => {
    const text =
      "Call +44 20 7946 0958 or (555) 123-4567 or 555-123-4567 or 555.123.4567 or +33142685300 or 555-1234.";
    expect(found("phone", text)).toEqual([
      "+44 20 7946 0958",
      "(555) 123-4567",
      "555-123-4567",
      "555.123.4567",
      "+33142685300",
      "555-1234",
    ]);
  });
  it("finds numbers on consecutive lines separately", () => {
    expect(found("phone", "555-1234\n555-9876")).toEqual(["555-1234", "555-9876"]);
    expect(found("phone", "Tel 555-123-4567\r\n555-987-6543\n")).toEqual([
      "555-123-4567",
      "555-987-6543",
    ]);
  });
  it("leaves ids, years, versions, addresses and dates alone", () => {
    for (const text of [
      "Order 1234567890 shipped",
      "Years 2024-2025",
      "Version 1.2.3 and 10.4.1.2",
      "Server 192.168.100.200",
      "Dated 2024-03-15 and 15.03.2024",
      "Total 1,234,567.89",
      "Page 12 of 345",
      "Card 4111 1111 1111 1111",
      "IBAN GB82 WEST 1234 5698 7654 32",
      "ISBN 978-3-16-148410-0 maybe",
    ]) {
      expect(found("phone", text), text).toEqual([]);
    }
  });
});

describe("iban", () => {
  it("finds valid numbers with or without spaces, and not the word after", () => {
    expect(
      found("iban", "Pay GB82 WEST 1234 5698 7654 32 BIC WESTGB2L, or DE89370400440532013000."),
    ).toEqual(["GB82 WEST 1234 5698 7654 32", "DE89370400440532013000"]);
    expect(found("iban", "FR14 2004 1010 0505 0001 3M02 606")).toEqual([
      "FR14 2004 1010 0505 0001 3M02 606",
    ]);
  });
  it("rejects a bad checksum, a wrong length and look-alikes", () => {
    for (const text of [
      "GB82 WEST 1234 5698 7654 33",
      "DE89 3704 0044 0532 0130",
      "AB12 3456 7890",
      "SKU AB12CD34EF56",
      "ZZ99 9999 9999 9999 9999",
    ]) {
      expect(found("iban", text), text).toEqual([]);
    }
  });
});

describe("card", () => {
  it("finds Luhn-valid numbers of 13 to 19 digits, plain, spaced or dashed", () => {
    const text =
      "4111 1111 1111 1111; 5500-0000-0000-0004; 378282246310005; 4222222222222; 6011 1111 1111 1117 and 6200000000000005.";
    expect(found("card", text)).toEqual([
      "4111 1111 1111 1111",
      "5500-0000-0000-0004",
      "378282246310005",
      "4222222222222",
      "6011 1111 1111 1117",
      "6200000000000005",
    ]);
  });
  it("leaves numbers that fail Luhn, are too short or too long, or are all one digit", () => {
    for (const text of [
      "4111 1111 1111 1112",
      "1234 5678 9012 3456",
      "123456789012",
      "12345678901234567890",
      "0000 0000 0000 0000",
      "4111 1111-1111 1111",
      "ref 8923-1123",
    ]) {
      expect(found("card", text), text).toEqual([]);
    }
  });
});

describe("date", () => {
  it("finds numeric, ISO and written forms", () => {
    const text =
      "On 2024-03-15, 15/03/2024, 3/15/24, 15.03.2024, 15 March 2024, March 15, 2024, 1st of Sept. 2023 and Dec 31 1999.";
    expect(found("date", text)).toEqual([
      "2024-03-15",
      "15/03/2024",
      "3/15/24",
      "15.03.2024",
      "15 March 2024",
      "March 15, 2024",
      "1st of Sept. 2023",
      "Dec 31 1999",
    ]);
  });
  it("leaves version numbers, impossible dates and plain numbers alone", () => {
    for (const text of [
      "v1.2.3",
      "Release 10.12.15",
      "2024-13-01",
      "31/02/2024",
      "2023-02-29",
      "32 March 2024",
      "March 2024",
      "Call 123-45-6789",
      "12345678",
      "1/2",
    ]) {
      expect(found("date", text), text).toEqual([]);
    }
  });
  it("knows leap years", () => {
    expect(found("date", "2024-02-29")).toEqual(["2024-02-29"]);
    expect(found("date", "29 Feb 2023")).toEqual([]);
  });
});

describe("url", () => {
  it("finds addresses with a scheme, with www, or a bare domain, without the closing punctuation", () => {
    const text =
      "See https://example.com/a/b?x=1#top, www.example.org. Also (https://en.wikipedia.org/wiki/Foo_(bar)) and docs.example.io/guide!";
    expect(found("url", text)).toEqual([
      "https://example.com/a/b?x=1#top",
      "www.example.org",
      "https://en.wikipedia.org/wiki/Foo_(bar)",
      "docs.example.io/guide",
    ]);
  });
  it("leaves email addresses, file names, versions and plain words alone", () => {
    for (const text of [
      "mail me@example.com",
      "report.pdf and notes.txt",
      "version 1.2.3, pi is 3.14",
      "e.g. this or i.e. that",
      "https://",
      "Mr. Smith arrived. Then left.",
    ]) {
      expect(found("url", text), text).toEqual([]);
    }
  });
});

describe("ranges", () => {
  it("point at the right place in the text", () => {
    const text = "x jane@example.com y";
    expect(findPatternMatches("email", text)).toEqual([{ start: 2, end: 18 }]);
  });
});

describe("one match never swallows the start of the next", () => {
  it("phone: two national numbers in a row are both found", () => {
    expect(found("phone", "020 7946 0958 020 7946 0123")).toEqual([
      "020 7946 0958",
      "020 7946 0123",
    ]);
  });

  it("iban: a second IBAN right after the first is found too", () => {
    expect(found("iban", "GB82 WEST 1234 5698 7654 32 DE89 3704 0044 0532 0130 00")).toEqual([
      "GB82 WEST 1234 5698 7654 32",
      "DE89 3704 0044 0532 0130 00",
    ]);
  });

  it("card: a card followed by another number is still a card", () => {
    expect(found("card", "4222222222222 123456")).toEqual(["4222222222222"]);
  });
});

describe("web addresses, harder cases", () => {
  it("keeps an address made only of numbers when it has a scheme", () => {
    expect(found("url", "Open https://127.0.0.1/ now")).toEqual(["https://127.0.0.1/"]);
    expect(found("url", "Open http://10.0.0.1:8080/ now")).toEqual(["http://10.0.0.1:8080/"]);
  });

  it("still ignores a bare number with dots", () => {
    expect(found("url", "version 1.2.3 and 3.14")).toEqual([]);
  });

  it("keeps balanced brackets and drops the closing ones that are not part of it", () => {
    expect(found("url", "(see https://example.com/a_(b))")).toEqual(["https://example.com/a_(b)"]);
  });

  it("handles a very long run of closing brackets quickly", () => {
    const text = `https://example.com/${")".repeat(100_000)}`;
    const started = performance.now();
    expect(found("url", text)).toEqual(["https://example.com/"]);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
