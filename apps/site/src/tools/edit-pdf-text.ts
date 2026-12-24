// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ToolPage } from "./index";

export default {
  slug: "edit-pdf-text",
  name: "Edit PDF text",
  title: "Edit the text in a PDF for free | PDFoctopus",
  description:
    "Click a line or paragraph in your PDF and retype it, in the file's own font where possible. PDFoctopus is free, and the PDF stays on your device.",
  h1: "Edit the text in a PDF",
  answer:
    "PDFoctopus lets you click the words already in a PDF and retype them, in the same font, size and colour where the file allows it. It's free, and the PDF stays on your device.",
  mini: "annotate",
  steps: [
    "Press **Open a PDF** and choose your file.",
    "Pick **Edit** in the bar at the bottom, then press **Edit text**. Boxes appear around the lines on the page.",
    "Click a line with a purple box and type your change. If the line is part of a paragraph, the whole paragraph usually opens.",
    "Press Enter to apply a change to one line, or Ctrl+Enter for a paragraph. Esc cancels.",
    "Press **Save**. Or use **Save as**, under the ⋯ button, to keep the original and make a new copy.",
  ],
  sections: [
    {
      title: "One line or the whole paragraph",
      text: [
        "In a paragraph, the words move from line to line as you type, the way you'd expect. If your new text needs more lines than there's room for, the app tells you before it changes anything, because the extra lines would overlap what's below.",
        "To change only the line you clicked, press Edit just this line. That's handy for a date or a typo. A single line doesn't wrap, though, so a much longer one can run past its end.",
      ],
    },
    {
      title: "Why the font sometimes changes",
      text: [
        "Many PDFs only carry the letters they use. If yours has no capital Q in it, the font inside the file may not have one either.",
        "When you type a character that's missing, a standard font (Helvetica, Times or Courier) is used instead. You're told first, so you can reword it if you'd rather keep the font.",
      ],
    },
    {
      title: "What happens to the rest of the page",
      text: [
        "Nothing else moves. A PDF page isn't like a Word document, so a longer paragraph won't push the next one down. Small fixes work best. For a big rewrite, it's easier to go back to the original document if you have it.",
      ],
    },
  ],
  limits: [
    "Scanned pages. The words are part of a picture, so there's no text to change. Some scans have invisible text for searching, and that can't be edited either.",
    "Tables, and text that flows from one column or page to the next.",
    "Vertical, slanted or mirrored text, partly hidden text, and text inside a graphic.",
    "A paragraph that mixes fonts or sizes, like one with a bold word, can't be edited as a whole. You can still change it a line at a time.",
  ],
  faq: [
    {
      q: "Why can't I edit some of the text in my PDF?",
      a: "A line with a grey dashed box can't be edited. Hover over it or click it and the app tells you why. The ? button next to Edit text lists everything that can't be edited yet.",
    },
    {
      q: "Can I edit a scanned PDF?",
      a: "You can't edit the scanned words themselves. You can add a White-out box over them and put a Text box on top, both in the Edit tools. White-out isn't the way to hide something private. Use Redact for that.",
    },
    {
      q: "Is my PDF uploaded when I edit it?",
      a: "No. It's opened, changed and saved on your device, in the web app and in the Windows and Linux apps.",
    },
    {
      q: "What if the PDF is signed or locked?",
      a: "If it's digitally signed, you can edit it, but the change will show as made after signing, and some apps will say the signature is no longer valid. If the file doesn't allow changes, you need its permissions password first.",
    },
  ],
  guide: "editing-text",
  related: ["fill-pdf-form", "redact-pdf", "pdf-to-word"],
} satisfies ToolPage;
