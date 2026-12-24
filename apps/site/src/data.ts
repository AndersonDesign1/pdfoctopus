// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The landing page's content: the use cases in the tour, the questions, and where things live.

import type { IconName } from "./icons";

/** The web app. It used to be at the root; the landing page is there now. */
export const APP = "/app/";
export const REPO = "https://github.com/AndersonDesign1/pdfoctopus";
export const RELEASES = `${REPO}/releases`;
/**
 * The newest release's files. Every release carries copies with these fixed names (the release
 * workflow adds them), so the links never change and work without JavaScript.
 */
const LATEST = `${RELEASES}/latest/download`;
export const DOWNLOADS = {
  windows: `${LATEST}/PDFoctopus-windows-x64-setup.exe`,
  appImage: `${LATEST}/PDFoctopus-linux-x86_64.AppImage`,
  deb: `${LATEST}/PDFoctopus-linux-amd64.deb`,
  rpm: `${LATEST}/PDFoctopus-linux-x86_64.rpm`,
} as const;
export const ISSUES = `${REPO}/issues`;

/** The site's own pages, in the order the menu shows them. */
export const pages = [
  { href: "/use-cases/", label: "Use cases" },
  { href: "/guide/", label: "Guide" },
  { href: "/download/", label: "Download" },
  { href: "/changelog/", label: "Changelog" },
] as const;

export interface UseCase {
  icon: IconName;
  name: string;
  file: string;
  img: string;
  alt: string;
  title: string;
  /** Plain text, except **bold** for the button to press. */
  steps: string[];
}

export const cases: UseCase[] = [
  {
    icon: "signature",
    name: "Sign a contract",
    file: "contract.pdf",
    img: "/img/viewer.webp",
    alt: "A services agreement open in PDFoctopus, with the Sign tools showing",
    title: "Sign a contract",
    steps: ["Open the PDF", "Click **Sign**, then draw, type or upload", "Place it and save"],
  },
  {
    icon: "textbox",
    name: "Fill in a W-9",
    file: "fw9.pdf",
    img: "/img/form.webp",
    alt: "An IRS W-9 form open with its fields highlighted",
    title: "Fill in a tax form",
    steps: ["Open the form", "Click a field and type", "Save, or flatten it"],
  },
  {
    icon: "cursor-text",
    name: "Fix a typo",
    file: "invoice.pdf",
    img: "/img/edit.webp",
    alt: "Edit text mode on an invoice, every line outlined",
    title: "Fix the invoice",
    steps: ["Click **Edit text**", "Click the line", "Retype it, in its own font"],
  },
  {
    icon: "seal-check",
    name: "Check a signature",
    file: "signed.pdf",
    img: "/img/signed.webp",
    alt: "The signature panel saying the signature is intact",
    title: "Check who signed",
    steps: [
      "Open the signed PDF",
      "Click **Signatures**",
      "See who signed, when, and if it changed",
    ],
  },
];

export const faq: { q: string; a: string }[] = [
  {
    q: "Are my files uploaded?",
    a: "Not unless you ask. Your PDFs stay on your device, and Word or Office conversion asks before sending a file.",
  },
  { q: "Is it really free?", a: "Yes. No account, no trial and no watermark." },
  {
    q: "Is this the same as other PDF sites with a similar name?",
    a: "No. PDFoctopus is the free, open-source app at pdfoctopus.app. It has no paid plan and never asks for a card.",
  },
  {
    q: "Does it work offline?",
    a: "Yes. After your first visit, your browser keeps a copy of the app.",
  },
  {
    q: "Are the digital signatures real?",
    a: "Yes. They're standard PAdES signatures made with your own digital ID, the kind Adobe Reader checks.",
  },
  {
    q: "Is there a Mac or Linux app?",
    a: "There's a Linux app, but no Mac app yet. The web app works on any computer with a modern browser.",
  },
  {
    q: "Do you track me?",
    a: "No. The app has no tracking, and the website counts visits without cookies.",
  },
];

/** Everyday things people do with PDFoctopus, for the use cases page. */
export interface Use {
  id: string;
  icon: IconName;
  /** Who or when, short: the page's index lists these. */
  label: string;
  title: string;
  /** Two sentences at most. */
  text: string;
  mini: "sign" | "merge" | "redact" | "forms" | "annotate" | "organise" | "protect";
  /** The tools it uses, each with its section of the user guide. */
  tools: { name: string; guide: string }[];
}

export const uses: Use[] = [
  {
    id: "renting",
    icon: "house-line",
    label: "Renting a home",
    title: "Sign the lease without printing it.",
    text: "Draw or type your signature, place it on the line and save. Fill in the application form in the same app.",
    mini: "sign",
    tools: [
      { name: "Sign", guide: "signing" },
      { name: "Forms", guide: "forms" },
    ],
  },
  {
    id: "freelancing",
    icon: "briefcase",
    label: "Freelance work",
    title: "Send the invoice with its receipts.",
    text: "Fix a wrong date in the invoice's own font, then merge it with your receipts into one file. Your client gets one tidy PDF.",
    mini: "merge",
    tools: [
      { name: "Edit text", guide: "editing-text" },
      { name: "Merge", guide: "pages" },
    ],
  },
  {
    id: "sharing",
    icon: "bank",
    label: "Sharing a statement",
    title: "Send a bank statement, minus the account number.",
    text: "Redaction removes the text for good, not just covers it. Add a password before the file leaves your device.",
    mini: "redact",
    tools: [
      { name: "Redact", guide: "annotating" },
      { name: "Password", guide: "password-compress-export-and-new-pdfs" },
    ],
  },
  {
    id: "taxes",
    icon: "receipt",
    label: "Taxes and forms",
    title: "Fill in a tax form and lock it in.",
    text: "Click a field and type, tick the boxes, then flatten it so nothing moves. It works on forms like the IRS W-9.",
    mini: "forms",
    tools: [{ name: "Forms", guide: "forms" }],
  },
  {
    id: "applying",
    icon: "paper-plane-tilt",
    label: "Job applications",
    title: "Fit your CV under the upload limit.",
    text: "Put your CV and cover letter in one PDF, then save a smaller copy. Three presets keep it readable.",
    mini: "protect",
    tools: [
      { name: "Merge", guide: "pages" },
      { name: "Compress", guide: "password-compress-export-and-new-pdfs" },
    ],
  },
  {
    id: "studying",
    icon: "graduation-cap",
    label: "Studying",
    title: "Highlight a reading and keep your notes in it.",
    text: "Highlight, underline and add notes right on the page. Rotate or reorder scanned pages first.",
    mini: "annotate",
    tools: [
      { name: "Annotate", guide: "annotating" },
      { name: "Pages", guide: "pages" },
    ],
  },
];
