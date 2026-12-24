// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ToolPage } from "./index";

export default {
  slug: "redact-pdf",
  name: "Redact PDFs",
  title: "Redact a PDF and remove the text for good | PDFoctopus",
  description:
    "Black out names, numbers or pictures in a PDF with PDFoctopus. What's under the marks is removed, not just covered. Free, and done on your device.",
  h1: "Redact a PDF",
  answer:
    "PDFoctopus removes the text and pictures you mark in a PDF and draws black boxes where they were. It's free, and the PDF stays on your device while you do it.",
  mini: "redact",
  steps: [
    "Open your PDF, pick **Protect** in the dock at the bottom and press **Redact**.",
    "Drag over each thing you want gone. To mark a word everywhere, press Ctrl+F, search for it and click **Redact all**.",
    "Look through the marks. Nothing has been removed yet. To drop one, go to **Annotate**, press **Select**, click the mark and press Delete, then come back to **Protect**.",
    "Press **Apply redactions**, read what will be removed, and press **Apply redactions** again.",
    "Check the pages, then save. Use **Save as** if you want to keep the original too.",
  ],
  sections: [
    {
      title: "Why a black box on its own isn't enough",
      text: [
        "If you only draw a shape over some text, the text is still in the file underneath. Someone could select it, copy it or search for it. White-out in PDFoctopus works like that too, so don't use it to hide anything private.",
        "Redact takes the text and pictures under your marks out of the pages. PDFoctopus then checks that no text, picture content or comments are left under them. When you save, it rewrites the whole file so the removed parts aren't left inside it.",
      ],
    },
    {
      title: "Finding emails, phone numbers and card numbers",
      text: [
        "Next to the search box there's a Patterns menu. It can mark every email address, phone number, IBAN, payment card number, date or web address it finds. Go through the marks yourself before you apply them, because it can miss things or mark something you wanted to keep.",
        "Search and Patterns only find real text. If a page is just a scanned picture, drag over the words by hand. The part of the picture under the mark is wiped.",
      ],
    },
    {
      title: "Other places the same details can hide",
      text: [
        "Redacting changes the pages, not everything in the file. The title and other properties, bookmarks, attachments and hidden layers stay as they were, so a name you removed from page one could still be in the title. Check those before you share the file.",
        "Also watch what sits next to your marks. If a mark touches a line, a table border or a shape, the whole drawing goes, even the part outside the mark. Comments, highlights and links under a mark are deleted too.",
      ],
    },
  ],
  limits: [
    "It doesn't clean the document's properties, bookmarks, attachments or hidden layers.",
    "It won't redact over a form field. Flatten the form first, or move the mark.",
    "It can't keep digital signatures working. Applying redactions breaks any that are in the file, so redact first and sign afterwards.",
    "It can't find words inside scanned pictures. You have to mark those by hand.",
  ],
  faq: [
    {
      q: "Can I undo a redaction?",
      a: "Yes, until you save. After that it's final in the saved file, so keep a copy of the original if you might need it.",
    },
    {
      q: "Can someone get the text back from under the black box?",
      a: "Not from under the box in the saved file, because the text isn't there any more. It could still be somewhere you didn't mark, like another page or the document's title, and it's still in any older copy of the file.",
    },
    {
      q: "Is my PDF uploaded to be redacted?",
      a: "No. The marking, removing and saving all happen on your device, in the web app and in the desktop app.",
    },
    {
      q: "I marked the text. Is that enough?",
      a: "No. Marks don't remove anything by themselves. Press Apply redactions, then save, and share the saved file.",
    },
  ],
  guide: "annotating",
  related: ["password-protect-pdf", "edit-pdf-text", "sign-pdf"],
} satisfies ToolPage;
