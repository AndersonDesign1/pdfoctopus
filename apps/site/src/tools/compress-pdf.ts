// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ToolPage } from "./index";

export default {
  slug: "compress-pdf",
  name: "Compress PDFs",
  title: "Compress a PDF for free | PDFoctopus",
  description:
    "Make a PDF smaller with PDFoctopus. Pick a quality or a size in MB, see the new size, then save a copy. It's free, and your PDF stays on your device.",
  h1: "Make a PDF smaller",
  answer:
    "PDFoctopus makes a smaller copy of your PDF, mostly by shrinking the pictures in it. It's free, your PDF stays on your device, and you see the new size before you save.",
  mini: "protect",
  steps: [
    "Open your PDF, go to **Pages** at the bottom and press **Compress**.",
    "Pick **High quality**, **Balanced** or **Smallest**. If you have a size to stay under, pick **Smaller than** and type it in MB.",
    "Press **Compress** and see how big the copy is.",
    "If you're happy with it, press **Save compressed copy…**. If not, pick another setting and try again.",
  ],
  sections: [
    {
      title: "Which setting to pick",
      text: [
        "Balanced is a good place to start. It scales large pictures down to 200 dpi, which is fine for sharing and printing. Smallest goes down to 120 dpi and compresses pictures harder, so it suits email and reading on a screen.",
        "High quality doesn't touch the pictures at all. It only tidies up the file, so it often saves less. Normal text stays sharp with every setting. In a scan the words are part of a picture, so they can get rougher with Balanced or Smallest.",
      ],
    },
    {
      title: "When you've been given a size limit",
      text: [
        "Some forms and inboxes only take files up to a certain size. Type that number next to Smaller than, and PDFoctopus tries up to 8 times to find the best quality that fits.",
        "If it can't get there, it tells you how close it got. The lower the number, the rougher the pictures can look, so check the copy before you send it.",
      ],
    },
    {
      title: "Why some PDFs hardly shrink",
      text: [
        "The Compress window shows what takes up the space: pictures, fonts, page content and so on. If it's mostly pictures, there's often room to shrink. If it's mostly text and fonts, or the pictures are already small, there may be little to gain.",
        "A PDF that's been changed and saved many times can also carry old versions of itself. Any of the settings clears those out.",
      ],
    },
  ],
  limits: [
    "Balanced, Smallest and Smaller than lower the quality of pictures they shrink, and you can't get it back from the copy. Keep your original.",
    "Pure black and white scans may barely shrink, because those pictures are left as they are.",
    "A PDF with a password can't be compressed until you remove the password or set a new one.",
    "Compressing rebuilds the file, so digital signatures won't be valid in the copy. They're still fine in the original.",
  ],
  faq: [
    {
      q: "Is my PDF uploaded to be compressed?",
      a: "No. It's compressed on your own device, in the web app and in the Windows and Linux apps.",
    },
    {
      q: "Will compressing change my original file?",
      a: "No. The smaller version is saved as a new file, and the one you have open stays as it was. If you have unsaved changes, they're included in the copy.",
    },
    {
      q: "Can I make a PDF smaller without losing quality?",
      a: "Yes, with High quality. It leaves the pictures exactly as they are and only rebuilds the file. How much that saves depends on the PDF, and sometimes it's nothing.",
    },
    {
      q: "Why does it say my file can't be made smaller?",
      a: "The setting you picked would save less than 1%, so there's no copy worth saving. If you weren't on Smallest, try that. If that doesn't help either, the PDF is probably about as small as it'll get.",
    },
  ],
  guide: "password-compress-export-and-new-pdfs",
  related: ["merge-pdf", "password-protect-pdf", "pdf-to-word"],
} satisfies ToolPage;
