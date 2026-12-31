// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writing systems for text editing (Phase 6, step 3): which way text reads, Arabic letter
// forms, and where Chinese, Japanese and Korean text may break. Pure functions, no MuPDF.
//
// Right-to-left text is drawn in a PDF in visual order: the glyphs left to right as they're
// seen. People read and type it in logical order. `toLogical` and `toVisual` turn one into the
// other for a line read right to left (a small part of the Unicode bidirectional algorithm:
// right-to-left runs, with numbers and left-to-right words inside them). Where the result is in
// doubt (`toLogical` gives text that doesn't come back the same), the line is refused.
//
// Arabic letters change shape with their neighbours. A PDF draws each shape as its own glyph;
// only a font whose ToUnicode map gives each glyph's Presentation Forms character tells which
// shape a glyph is, so only then can new text be shaped (`shapeArabic`) and drawn with it.

// ---------------------------------------------------------------------------------------------
// Character classes

export const CJK = /[ᄀ-ᇿ⺀-鿿ꥠ-꥿가-퟿豈-﫿＀-￯]|[\u{20000}-\u{3ffff}]/u;
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7ff]/;
export const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const HEBREW = /[֐-׿יִ-ﭏ]/;
export const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
/** Arabic and Hebrew marks (vowel points), which sit on the letter before. */
const MARK = /[֑-ׇؐ-ًؚ-ٰٟۖ-ۭ࣓-ࣿ]/;
/** Characters that change the direction of text explicitly. */
export const BIDI_CONTROL = /[؜‎‏‪-‮⁦-⁩]/;

type Bidi = "R" | "L" | "EN" | "ES" | "ET" | "CS" | "WS" | "ON" | "NSM";

function bidiClass(ch: string): Bidi {
  const cp = ch.codePointAt(0) as number;
  if (MARK.test(ch)) {
    return "NSM";
  }
  if (
    (cp >= 0x30 && cp <= 0x39) ||
    (cp >= 0x6_60 && cp <= 0x6_69) ||
    (cp >= 0x6_f0 && cp <= 0x6_f9)
  ) {
    return "EN";
  }
  if (cp === 0x6_6b || cp === 0x6_6c) {
    return "CS";
  }
  if (HEBREW.test(ch) || ARABIC.test(ch)) {
    return "R";
  }
  if (ch === "+" || ch === "-" || ch === "−") {
    return "ES";
  }
  if (ch === "," || ch === "." || ch === ":" || ch === "/" || ch === " ") {
    return "CS";
  }
  if (/[#$%°¢£¤¥±‰′″₠-⃏]/.test(ch)) {
    return "ET";
  }
  if (/\s/.test(ch)) {
    return "WS";
  }
  if (/[\p{L}\p{M}]/u.test(ch)) {
    return "L";
  }
  return "ON";
}

const MIRROR: Record<string, string> = {
  "(": ")",
  ")": "(",
  "[": "]",
  "]": "[",
  "{": "}",
  "}": "{",
  "<": ">",
  ">": "<",
  "«": "»",
  "»": "«",
  "‹": "›",
  "›": "‹",
};

/**
 * Embedding levels for text in a paragraph read right to left: 1 for right-to-left (and
 * neutral) characters, 2 for left-to-right words and numbers.
 */
function levels(chars: string[]): number[] {
  const types: Bidi[] = chars.map(bidiClass);
  // W1: a mark takes the type of the character before it.
  for (let i = 0; i < types.length; i++) {
    if (types[i] === "NSM") {
      types[i] = i > 0 ? (types[i - 1] as Bidi) : "R";
    }
  }
  // W4: one separator between two numbers joins them ("1,250", "12.5").
  for (let i = 1; i + 1 < types.length; i++) {
    const t = types[i];
    if ((t === "ES" || t === "CS") && types[i - 1] === "EN" && types[i + 1] === "EN") {
      types[i] = "EN";
    }
  }
  // W5: currency and percent signs next to a number go with it.
  for (let i = 0; i < types.length; i++) {
    if (types[i] !== "ET") {
      continue;
    }
    let j = i;
    while (j < types.length && types[j] === "ET") {
      j++;
    }
    const next = types[j];
    const prev = types[i - 1];
    if (prev === "EN" || next === "EN") {
      for (let k = i; k < j; k++) {
        types[k] = "EN";
      }
    }
    i = j - 1;
  }
  // W6: other separators are neutral.
  for (let i = 0; i < types.length; i++) {
    const t = types[i];
    if (t === "ES" || t === "ET" || t === "CS") {
      types[i] = "ON";
    }
  }
  // W7: a number after left-to-right text is left-to-right.
  let strong: Bidi = "R";
  for (let i = 0; i < types.length; i++) {
    const t = types[i];
    if (t === "L" || t === "R") {
      strong = t;
    } else if (t === "EN" && strong === "L") {
      types[i] = "L";
    }
  }
  const dir = (t: Bidi | undefined) => (t === "L" ? "L" : t === "R" || t === "EN" ? "R" : null);
  // N0: a pair of brackets goes one way, both ends alike. Right to left if there's right-to-left
  // text inside; left to right if there's only left-to-right text inside and left-to-right text
  // before the opening one; else (nothing strong inside) left to the rules below.
  for (const [open, close] of bracketPairs(chars, types)) {
    let inside: "L" | "R" | null = null;
    for (let k = open + 1; k < close; k++) {
      const d = dir(types[k]);
      if (d === "R") {
        inside = "R";
        break;
      }
      if (d === "L") {
        inside = "L";
      }
    }
    if (inside === null) {
      continue;
    }
    let resolved: Bidi = "R";
    if (inside === "L") {
      let before: "L" | "R" = "R";
      for (let k = open - 1; k >= 0; k--) {
        const d = dir(types[k]);
        if (d) {
          before = d;
          break;
        }
      }
      resolved = before === "L" ? "L" : "R";
    }
    types[open] = resolved;
    types[close] = resolved;
  }
  // N1, N2: neutrals between two left-to-right characters are left-to-right; others go with the
  // paragraph (right to left). Numbers count as right-to-left here.
  for (let i = 0; i < types.length; i++) {
    if (dir(types[i]) !== null) {
      continue;
    }
    let j = i;
    while (j < types.length && dir(types[j]) === null) {
      j++;
    }
    const before = i > 0 ? dir(types[i - 1]) : "R";
    const after = j < types.length ? dir(types[j]) : "R";
    const resolved: Bidi = before === "L" && after === "L" ? "L" : "R";
    for (let k = i; k < j; k++) {
      types[k] = resolved;
    }
    i = j - 1;
  }
  // L1: spaces at the end of the line are at the paragraph's level.
  const out = types.map((t) => (t === "L" || t === "EN" ? 2 : 1));
  for (let i = out.length - 1; i >= 0 && /\s/.test(chars[i] as string); i--) {
    out[i] = 1;
  }
  return out;
}

const OPENING: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const CLOSING = new Set(Object.values(OPENING));
const MAX_BRACKET_DEPTH = 63;

/**
 * Matching brackets (BD16), as [opening, closing] positions sorted by the opening one. Only
 * brackets still neutral take part; a closing bracket with no opening one is left alone.
 */
function bracketPairs(chars: string[], types: Bidi[]): [number, number][] {
  const stack: { at: number; close: string }[] = [];
  const pairs: [number, number][] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i] as string;
    if (types[i] !== "ON") {
      continue;
    }
    const close = OPENING[ch];
    if (close) {
      if (stack.length >= MAX_BRACKET_DEPTH) {
        break;
      }
      stack.push({ at: i, close });
    } else if (CLOSING.has(ch)) {
      for (let s = stack.length - 1; s >= 0; s--) {
        if ((stack[s] as { close: string }).close !== ch) {
          continue;
        }
        pairs.push([(stack[s] as { at: number }).at, i]);
        stack.length = s;
        break;
      }
    }
  }
  return pairs.sort((a, b) => a[0] - b[0]);
}

/** Embedding levels of text read right to left (1 or 2 each), for tests. */
export function rightToLeftLevels(text: string): number[] {
  return levels([...text]);
}

/** Reorder by levels (L2) and mirror brackets read right to left (L4). Its own inverse. */
function reorder(chars: string[], lv: number[]): string[] {
  const out = [...chars];
  for (let i = 0; i < out.length; i++) {
    if ((lv[i] as number) < 2) {
      continue;
    }
    let j = i;
    while (j < out.length && (lv[j] as number) >= 2) {
      j++;
    }
    const run = out.slice(i, j).reverse();
    out.splice(i, j - i, ...run);
    i = j - 1;
  }
  out.reverse();
  // After reversing, level i of out is level (n - 1 - i) of the input.
  const n = out.length;
  return out.map((c, i) => ((lv[n - 1 - i] as number) === 1 ? (MIRROR[c] ?? c) : c));
}

/** A line read right to left, in the order it's drawn (left to right). */
export function toVisual(logical: string): string {
  const chars = [...logical];
  return reorder(chars, levels(chars)).join("");
}

/**
 * The reading order of a line drawn left to right (`visual`) that reads right to left, or null
 * when it can't be told for certain: drawing the result again wouldn't give the same glyphs, or
 * the line is mostly left-to-right text with some right-to-left words in it.
 */
export function toLogical(visual: string): string | null {
  const chars = [...visual];
  if (BIDI_CONTROL.test(visual)) {
    return null;
  }
  const strong = chars.map(bidiClass).filter((t) => t === "L" || t === "R");
  if (!strong.includes("R")) {
    return null;
  }
  if (strong[0] === "L" && strong.at(-1) === "L") {
    return null;
  }
  const logical = reorder(chars, levels(chars)).join("");
  return toVisual(logical) === visual ? logical : null;
}

// ---------------------------------------------------------------------------------------------
// Arabic letter forms

/** Each letter's forms: isolated, final, initial, medial (the last two for letters that join on
 * both sides). From Arabic Presentation Forms-A and -B. */
const FORMS: Record<string, readonly number[]> = {
  ء: [0xfe_80],
  آ: [0xfe_81, 0xfe_82],
  أ: [0xfe_83, 0xfe_84],
  ؤ: [0xfe_85, 0xfe_86],
  إ: [0xfe_87, 0xfe_88],
  ئ: [0xfe_89, 0xfe_8a, 0xfe_8b, 0xfe_8c],
  ا: [0xfe_8d, 0xfe_8e],
  ب: [0xfe_8f, 0xfe_90, 0xfe_91, 0xfe_92],
  ة: [0xfe_93, 0xfe_94],
  ت: [0xfe_95, 0xfe_96, 0xfe_97, 0xfe_98],
  ث: [0xfe_99, 0xfe_9a, 0xfe_9b, 0xfe_9c],
  ج: [0xfe_9d, 0xfe_9e, 0xfe_9f, 0xfe_a0],
  ح: [0xfe_a1, 0xfe_a2, 0xfe_a3, 0xfe_a4],
  خ: [0xfe_a5, 0xfe_a6, 0xfe_a7, 0xfe_a8],
  د: [0xfe_a9, 0xfe_aa],
  ذ: [0xfe_ab, 0xfe_ac],
  ر: [0xfe_ad, 0xfe_ae],
  ز: [0xfe_af, 0xfe_b0],
  س: [0xfe_b1, 0xfe_b2, 0xfe_b3, 0xfe_b4],
  ش: [0xfe_b5, 0xfe_b6, 0xfe_b7, 0xfe_b8],
  ص: [0xfe_b9, 0xfe_ba, 0xfe_bb, 0xfe_bc],
  ض: [0xfe_bd, 0xfe_be, 0xfe_bf, 0xfe_c0],
  ط: [0xfe_c1, 0xfe_c2, 0xfe_c3, 0xfe_c4],
  ظ: [0xfe_c5, 0xfe_c6, 0xfe_c7, 0xfe_c8],
  ع: [0xfe_c9, 0xfe_ca, 0xfe_cb, 0xfe_cc],
  غ: [0xfe_cd, 0xfe_ce, 0xfe_cf, 0xfe_d0],
  ف: [0xfe_d1, 0xfe_d2, 0xfe_d3, 0xfe_d4],
  ق: [0xfe_d5, 0xfe_d6, 0xfe_d7, 0xfe_d8],
  ك: [0xfe_d9, 0xfe_da, 0xfe_db, 0xfe_dc],
  ل: [0xfe_dd, 0xfe_de, 0xfe_df, 0xfe_e0],
  م: [0xfe_e1, 0xfe_e2, 0xfe_e3, 0xfe_e4],
  ن: [0xfe_e5, 0xfe_e6, 0xfe_e7, 0xfe_e8],
  ه: [0xfe_e9, 0xfe_ea, 0xfe_eb, 0xfe_ec],
  و: [0xfe_ed, 0xfe_ee],
  ى: [0xfe_ef, 0xfe_f0],
  ي: [0xfe_f1, 0xfe_f2, 0xfe_f3, 0xfe_f4],
  پ: [0xfb_56, 0xfb_57, 0xfb_58, 0xfb_59],
  چ: [0xfb_7a, 0xfb_7b, 0xfb_7c, 0xfb_7d],
  ژ: [0xfb_8a, 0xfb_8b],
  ک: [0xfb_8e, 0xfb_8f, 0xfb_90, 0xfb_91],
  گ: [0xfb_92, 0xfb_93, 0xfb_94, 0xfb_95],
  ی: [0xfb_fc, 0xfb_fd, 0xfb_fe, 0xfb_ff],
};
/** Lam followed by an alef: one glyph, isolated or final. */
const LAM_ALEF: Record<string, readonly [number, number]> = {
  آ: [0xfe_f5, 0xfe_f6],
  أ: [0xfe_f7, 0xfe_f8],
  إ: [0xfe_f9, 0xfe_fa],
  ا: [0xfe_fb, 0xfe_fc],
};
const TATWEEL = "ـ";

const BASE = new Map<string, string>();
for (const [letter, forms] of Object.entries(FORMS)) {
  for (const f of forms) {
    BASE.set(String.fromCodePoint(f), letter);
  }
}
for (const [alef, forms] of Object.entries(LAM_ALEF)) {
  for (const f of forms) {
    BASE.set(String.fromCodePoint(f), `ل${alef}`);
  }
}

/** Whether a character is an Arabic letter that changes shape (so needs its forms to write). */
export function needsShaping(ch: string): boolean {
  const forms = FORMS[ch];
  return forms !== undefined && forms.length > 1;
}

/** Whether a character is one of the Presentation Forms this file knows. */
export function isArabicForm(ch: string): boolean {
  return BASE.has(ch);
}

/** A letter's isolated form, or the character itself if it has none. */
export function isolatedForm(ch: string): string {
  const forms = FORMS[ch];
  return forms ? String.fromCodePoint(forms[0] as number) : ch;
}

/** The letter an isolated form stands for, or null if it isn't one (lam-alef included). */
export function isolatedLetter(ch: string): string | null {
  const letter = BASE.get(ch);
  return letter && letter.length === 1 && isolatedForm(letter) === ch ? letter : null;
}

/** Presentation forms back to the letters they stand for (as people type them). */
export function unshapeArabic(text: string): string {
  let out = "";
  for (const ch of text) {
    out += BASE.get(ch) ?? ch;
  }
  return out;
}

const joinsBoth = (ch: string | undefined) =>
  ch === TATWEEL || (ch !== undefined && (FORMS[ch]?.length ?? 0) === 4);
const joinsBefore = (ch: string | undefined) =>
  ch === TATWEEL || (ch !== undefined && (FORMS[ch]?.length ?? 0) >= 2);

/**
 * Arabic letters (in reading order) as their joined forms: each letter takes its isolated,
 * initial, medial or final form from the letters next to it, and lam with alef becomes one
 * glyph. Other characters are left as they are.
 */
export function shapeArabic(text: string): string {
  const chars = [...text];
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i] as string;
    const prev = chars[i - 1];
    const next = chars[i + 1];
    const fromPrev = joinsBoth(prev) && joinsBefore(ch);
    if (ch === "ل" && next !== undefined && LAM_ALEF[next]) {
      const [isolated, final] = LAM_ALEF[next] as [number, number];
      out += String.fromCodePoint(fromPrev ? final : isolated);
      i++;
      continue;
    }
    const forms = FORMS[ch];
    if (!forms) {
      out += ch;
      continue;
    }
    const toNext = forms.length === 4 && joinsBefore(next);
    const form =
      fromPrev && toNext
        ? forms[3]
        : fromPrev
          ? forms[1]
          : toNext
            ? forms[2]
            : (forms[0] as number);
    out += String.fromCodePoint(form ?? (forms[0] as number));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Breaking Chinese, Japanese and Korean text

/** Characters a line mustn't start with (closing brackets, small kana, punctuation). */
const NO_START = new Set([
  ..."、。，．,.：；:;？！?!）)」』】〕〉》〙〗｝}］]〟’”ー‐゠–〜～・ゝゞヽヾ々〻%％",
  ..."ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ",
]);
/** Characters a line mustn't end with (opening brackets and quotes). */
const NO_END = new Set([..."（(「『【〔〈《〘〖｛{［[〝‘“"]);

/**
 * Where a line of text may break inside a word (a run without spaces): between two characters
 * when either is Chinese or Japanese, except before closing punctuation or after an opening
 * bracket (kinsoku). Korean breaks at its spaces, like English. Returns the pieces to keep
 * together.
 */
export function breakUnits(word: string): string[] {
  const chars = [...word];
  const units: string[] = [];
  let current = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i] as string;
    const prev = chars[i - 1];
    if (
      current &&
      prev !== undefined &&
      (CJK.test(prev) || CJK.test(ch)) &&
      !HANGUL.test(prev) &&
      !HANGUL.test(ch) &&
      !NO_START.has(ch) &&
      !NO_END.has(prev)
    ) {
      units.push(current);
      current = "";
    }
    current += ch;
  }
  if (current) {
    units.push(current);
  }
  return units;
}

/**
 * Whether a line ending with `a` and the next starting with `b` join without a space: Chinese
 * and Japanese, which break between characters. Korean puts spaces between words, so a line
 * of it broken at a space keeps that space.
 */
export function joinsWithoutSpace(a: string, b: string): boolean {
  return CJK.test(a) && CJK.test(b) && !HANGUL.test(a) && !HANGUL.test(b);
}

// ---------------------------------------------------------------------------------------------

/**
 * What the Word export (wordRtl.ts) needs of this file. The engine hands it over, instead of the
 * export importing it: the build would then make this file a separate download, which adds to
 * what everyone loads first.
 */
export const READING_TOOLS = { bidiClass, levels, reorder };

export type ReadingTools = typeof READING_TOOLS;
