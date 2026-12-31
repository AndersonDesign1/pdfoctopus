// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Finds things that look like personal or financial data in plain text, so "Redact all" can
// mark every one at once: email addresses, phone numbers, IBANs, payment card numbers, dates
// and web addresses. Pure functions on a string, no PDF in sight.
//
// The detectors lean towards *not* matching a doubtful string: a number that merely looks like
// a card (it fails the Luhn check), an IBAN with a bad checksum, or "1.2.3" are left alone.
// Matches are only ever marks the user reviews before applying, so a miss costs them a manual
// mark, while a wrong hit makes them check one more mark.

export type PatternKind = "email" | "phone" | "iban" | "card" | "date" | "url";

/** A match: the half-open range [start, end) of the text it was found in. */
export interface PatternMatch {
  start: number;
  end: number;
}

/** The patterns offered in the UI, in menu order. */
export const PATTERNS: readonly {
  kind: PatternKind;
  label: string;
  plural: string;
  hint: string;
}[] = [
  { kind: "email", plural: "email addresses", label: "Email addresses", hint: "name@example.com" },
  {
    kind: "phone",
    plural: "phone numbers",
    label: "Phone numbers",
    hint: "+44 20 7946 0958, (555) 123-4567",
  },
  { kind: "iban", plural: "IBANs", label: "IBANs", hint: "Bank account numbers, checksum checked" },
  {
    kind: "card",
    plural: "card numbers",
    label: "Payment card numbers",
    hint: "13 to 19 digits, Luhn checked",
  },
  { kind: "date", plural: "dates", label: "Dates", hint: "2024-03-15, 15/03/2024, 15 March 2024" },
  {
    kind: "url",
    plural: "web addresses",
    label: "Web addresses",
    hint: "https://example.com, www.example.com",
  },
];

/** Every non-overlapping match of one pattern in the text, in order. */
export function findPatternMatches(kind: PatternKind, text: string): PatternMatch[] {
  switch (kind) {
    case "email":
      return findEmails(text);
    case "phone":
      return findPhones(text);
    case "iban":
      return findIbans(text);
    case "card":
      return findCards(text);
    case "date":
      return findDates(text);
    case "url":
      return findUrls(text);
  }
}

// --- Checks -------------------------------------------------------------------------------

/** The Luhn checksum payment cards use. Digits only. */
export function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) {
    return false;
  }
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) {
        d -= 9;
      }
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** IBAN length by country: a number of the wrong length for its country isn't an IBAN. */
const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24,
  AE: 23,
  AL: 28,
  AT: 20,
  AZ: 28,
  BA: 20,
  BE: 16,
  BG: 22,
  BH: 22,
  BR: 29,
  BY: 28,
  CH: 21,
  CR: 22,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  DO: 28,
  EE: 20,
  EG: 29,
  ES: 24,
  FI: 18,
  FO: 18,
  FR: 27,
  GB: 22,
  GE: 22,
  GI: 23,
  GL: 18,
  GR: 27,
  GT: 28,
  HR: 21,
  HU: 28,
  IE: 22,
  IL: 23,
  IQ: 23,
  IS: 26,
  IT: 27,
  JO: 30,
  KW: 30,
  KZ: 20,
  LB: 28,
  LC: 32,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MD: 24,
  ME: 22,
  MK: 19,
  MR: 27,
  MT: 31,
  MU: 30,
  NL: 18,
  NO: 15,
  PK: 24,
  PL: 28,
  PS: 29,
  PT: 25,
  QA: 29,
  RO: 24,
  RS: 22,
  SA: 24,
  SC: 31,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  ST: 25,
  SV: 28,
  TL: 23,
  TN: 24,
  TR: 26,
  UA: 29,
  VA: 22,
  VG: 24,
  XK: 20,
};

/** Whether a string (spaces allowed) is a valid IBAN: known country, right length, mod 97 = 1. */
export function ibanValid(value: string): boolean {
  const iban = value.replace(/ /g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban)) {
    return false;
  }
  if (IBAN_LENGTHS[iban.slice(0, 2)] !== iban.length) {
    return false;
  }
  // Move the first four characters to the end, turn letters into numbers (A=10 … Z=35), and
  // take the remainder piece by piece so the number never gets too big.
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    const digits = code >= 65 ? String(code - 55) : ch;
    for (const d of digits) {
      remainder = (remainder * 10 + (d.charCodeAt(0) - 48)) % 97;
    }
  }
  return remainder === 1;
}

// --- Detectors ----------------------------------------------------------------------------

const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9][A-Za-z0-9._%+-]*@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g;

function findEmails(text: string): PatternMatch[] {
  const out: PatternMatch[] = [];
  for (const m of text.matchAll(EMAIL)) {
    // Two dots in a row, or a dot just before the @, aren't valid in an address.
    if (/\.\.|\.@/.test(m[0]) || /(^|\.)-|-(\.|@)/.test(m[0].split("@")[1] ?? "")) {
      continue;
    }
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

// A run that starts with "+", "(" or a digit, and mixes digits with spaces, dots, dashes and
// brackets. Whether it's really a phone number is decided below.
const PHONE = /(?<![\w+(.-])(?:\+|\()?\d[\d \t().-]{4,20}\d(?![\w-])/g;

function findPhones(text: string): PatternMatch[] {
  const out: PatternMatch[] = [];
  const re = new RegExp(PHONE.source, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    // Spaces only count between digits within a line: never reach across a line break.
    const raw = m[0].split(/[\r\n]/)[0] as string;
    let candidate = raw.replace(/[\s.-]+$/, "").replace(/\($/, "");
    if (!isPhone(candidate) && candidate.replace(/\D/g, "").length > 15) {
      // Two numbers written one after the other ("020 7946 0958 020 7946 0123") read as one
      // run too long to be a phone number. Take the first number that stands on its own and
      // carry on scanning right after it, so the next one isn't swallowed.
      candidate = shortestPhonePrefix(candidate);
    }
    if (!candidate || !isPhone(candidate)) {
      continue;
    }
    out.push({ start: m.index, end: m.index + candidate.length });
    // Resume where this number ended, not where the longer run did.
    re.lastIndex = m.index + candidate.length;
  }
  return out;
}

/**
 * The shortest whole-group start of `run` that is a phone number of 10 digits or more (the
 * short local shape 555-1234 would otherwise cut every run after its first two groups), or ""
 * if there is none.
 */
function shortestPhonePrefix(run: string): string {
  for (let i = 0; i < run.length; i++) {
    if (run[i] !== " " && run[i] !== "\t") {
      continue;
    }
    const prefix = run.slice(0, i).replace(/[\s.-]+$/, "");
    if (prefix.replace(/\D/g, "").length >= 10 && isPhone(prefix)) {
      return prefix;
    }
  }
  return "";
}

function isPhone(s: string): boolean {
  const digits = s.replace(/\D/g, "");
  const plus = s.startsWith("+");
  const hasSeparator = /[\s().-]/.test(s);
  // Brackets, if any, must pair up.
  if ((s.match(/\(/g) ?? []).length !== (s.match(/\)/g) ?? []).length) {
    return false;
  }
  if (/\(\)|\)\(|\s{2,}|[-.]{2,}/.test(s)) {
    return false;
  }
  if (digits.length < 7 || digits.length > 15) {
    return false;
  }
  // A plain run of digits is too often an id, an amount or a year range.
  if (!hasSeparator && !plus) {
    return false;
  }
  if (plus && !hasSeparator) {
    return digits.length >= 8;
  }
  // Without a "+", national numbers have 10 digits or more; 555-1234 (local) is the one
  // short shape allowed.
  if (!plus && digits.length < 10 && !/^\d{3}[-. ]\d{4}$/.test(s)) {
    return false;
  }
  // A lone digit between separators (978-3-16-148410-0) is an ISBN or a part number.
  if (!plus && s.split(/\D+/).some((g) => g.length === 1)) {
    return false;
  }
  // Groups of four digits (1234 5698 7654 32) are the tail of an IBAN or a card number.
  const groups = s.split(/\D+/).filter(Boolean);
  if (!plus && groups.length >= 3 && groups.slice(0, -1).every((g) => g.length === 4)) {
    return false;
  }
  // Things that share the look but aren't phone numbers.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) {
    return false; // IP address
  }
  if (looksLikeDate(s)) {
    return false;
  }
  if (digits.length >= 13 && luhnValid(digits)) {
    return false; // a card number
  }
  return true;
}

function looksLikeDate(s: string): boolean {
  return findDates(s).some((m) => m.start === 0 && m.end === s.length);
}

// 13 to 19 digits, optionally in groups split by single spaces or dashes.
const CARD = /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d]|-\d)/g;

function findCards(text: string): PatternMatch[] {
  const out: PatternMatch[] = [];
  const re = new RegExp(CARD.source, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    // The run may end in the start of another number ("4222222222222 123456"): give back
    // whole groups from the end until what's left is a card, and carry on right after it.
    let candidate = m[0];
    while (candidate && !isCard(candidate)) {
      const cut = Math.max(candidate.lastIndexOf(" "), candidate.lastIndexOf("-"));
      candidate = cut < 0 ? "" : candidate.slice(0, cut);
    }
    if (!candidate) {
      continue;
    }
    out.push({ start: m.index, end: m.index + candidate.length });
    re.lastIndex = m.index + candidate.length;
  }
  return out;
}

function isCard(s: string): boolean {
  const digits = s.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }
  if (/^(\d)\1+$/.test(digits)) {
    return false; // 0000 0000 0000 0000 passes Luhn, but isn't a card
  }
  if (!luhnValid(digits)) {
    return false;
  }
  // Groups split by a mix of spaces and dashes aren't a card number.
  return !(/ /.test(s) && /-/.test(s));
}

// Two letters, two digits, then groups of up to four letters or digits (with or without spaces).
const IBAN = /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{1,4}){2,8}(?![A-Za-z0-9])/g;

function findIbans(text: string): PatternMatch[] {
  const out: PatternMatch[] = [];
  const re = new RegExp(IBAN.source, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    // The match may run into a following capitalised word ("… 30 00 BIC") or a second IBAN:
    // give back whole groups from the end until what's left is valid.
    let candidate = m[0];
    while (candidate.length > 0 && !ibanValid(candidate)) {
      const cut = candidate.lastIndexOf(" ");
      if (cut < 0) {
        candidate = "";
        break;
      }
      candidate = candidate.slice(0, cut);
    }
    if (!candidate) {
      // Nothing valid starts here; an IBAN may still start at a later group of this run.
      const space = m[0].indexOf(" ");
      if (space >= 0) {
        re.lastIndex = m.index + space + 1;
      }
      continue;
    }
    out.push({ start: m.index, end: m.index + candidate.length });
    // Resume where this IBAN ended, so one that follows it straight away is found too.
    re.lastIndex = m.index + candidate.length;
  }
  return out;
}

const MONTHS =
  "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";
const MONTH_NUMBERS: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function daysIn(month: number, year: number): number {
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function validDay(day: number, month: number, year: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysIn(month, year);
}

/** A two-digit year means 19xx or 20xx; either way it only matters for February 29. */
function fullYear(y: string): number {
  return y.length === 2 ? 2000 + Number(y) : Number(y);
}

const DATE_ISO = /(?<![\d.\-/])(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?![\d]|[-/.]\d)/g;
const DATE_NUMERIC = /(?<![\d.\-/])(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?![\d]|[-/.]\d)/g;
const DATE_DAY_FIRST = new RegExp(
  `(?<![A-Za-z0-9])(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?[\\s-]+(${MONTHS})\\.?,?[\\s-]+(\\d{4})(?![\\d])`,
  "gi",
);
const DATE_MONTH_FIRST = new RegExp(
  `(?<![A-Za-z0-9])(${MONTHS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?![\\d])`,
  "gi",
);

function findDates(text: string): PatternMatch[] {
  const found: PatternMatch[] = [];
  const add = (m: RegExpMatchArray) => {
    found.push({ start: m.index as number, end: (m.index as number) + m[0].length });
  };
  for (const m of text.matchAll(DATE_ISO)) {
    if (validDay(Number(m[4]), Number(m[3]), Number(m[1]))) {
      add(m);
    }
  }
  for (const m of text.matchAll(DATE_NUMERIC)) {
    const [a, sep, b, y] = [Number(m[1]), m[2], Number(m[3]), m[4] as string];
    // 1.2.3 or 10.12.15 look like version numbers: dots need a four-digit year.
    if (sep === "." && y.length !== 4) {
      continue;
    }
    const year = fullYear(y);
    // Day first or month first: either reading has to be a real date.
    if (validDay(a, b, year) || validDay(b, a, year)) {
      add(m);
    }
  }
  for (const m of text.matchAll(DATE_DAY_FIRST)) {
    const month = MONTH_NUMBERS[(m[2] as string).slice(0, 3).toLowerCase()] as number;
    if (validDay(Number(m[1]), month, Number(m[3]))) {
      add(m);
    }
  }
  for (const m of text.matchAll(DATE_MONTH_FIRST)) {
    const month = MONTH_NUMBERS[(m[1] as string).slice(0, 3).toLowerCase()] as number;
    if (validDay(Number(m[2]), month, Number(m[3]))) {
      add(m);
    }
  }
  return dropOverlaps(found);
}

const TLDS =
  "com|org|net|edu|gov|io|co|uk|de|fr|nl|eu|us|ca|au|info|biz|app|dev|ai|me|ch|es|it|se|no|dk|fi|pl|be|at|ie|nz|jp|cn|in|br|ru|xyz|online|site|tech|store|cloud";
// With a scheme, with "www.", or a bare domain on a common ending (and not part of an email).
const URL_RE = new RegExp(
  `(?<![A-Za-z0-9@._%+-])(?:(?:https?|ftp)://[^\\s<>"'\`]+|www\\.[^\\s<>"'\`]+|(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\\.)+(?:${TLDS})(?![A-Za-z0-9@-])(?:[/?#][^\\s<>"'\`]*)?)`,
  "gi",
);

function findUrls(text: string): PatternMatch[] {
  const out: PatternMatch[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const full = m[0];
    // Count the brackets once and keep the counts up to date as characters come off, so a long
    // run of ")" is handled in one pass.
    let open = 0;
    let close = 0;
    for (let i = 0; i < full.length; i++) {
      if (full[i] === "(") {
        open++;
      } else if (full[i] === ")") {
        close++;
      }
    }
    // Punctuation that ends a sentence isn't part of the address; a closing bracket only is
    // when it has an opening one inside.
    let end = full.length;
    while (end > 0) {
      const last = full[end - 1] as string;
      if (/[.,;:!?'"\]}]/.test(last)) {
        end--;
      } else if (last === ")" && open < close) {
        end--;
        close--;
      } else {
        break;
      }
    }
    const url = full.slice(0, end);
    // A scheme with nothing after it isn't an address.
    if (/^(https?|ftp):\/\/$/i.test(url)) {
      continue;
    }
    // A bare number with dots (1.2.3, 3.14) isn't a domain. With a scheme or "www." it's an
    // address on purpose (https://127.0.0.1/), so only the bare shape is checked.
    if (!/^(https?|ftp):\/\//i.test(url) && !/[A-Za-z]/.test(url)) {
      continue;
    }
    out.push({ start: m.index, end: m.index + url.length });
  }
  return out;
}

/** Keep the first of any matches that overlap (found by different spellings of one date). */
function dropOverlaps(matches: PatternMatch[]): PatternMatch[] {
  const sorted = [...matches].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: PatternMatch[] = [];
  for (const m of sorted) {
    const last = out.at(-1);
    if (!last || m.start >= last.end) {
      out.push(m);
    }
  }
  return out;
}
