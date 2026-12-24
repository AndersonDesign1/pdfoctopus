// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ToolPage } from "./index";

export default {
  slug: "merge-pdf",
  name: "Merge and split PDFs",
  title: "Merge and split PDFs for free | PDFoctopus",
  description:
    "Join PDFs into one file, split one into several, and move pages around with PDFoctopus. It's free, and your PDFs stay on your device.",
  h1: "Merge PDFs, or split one up",
  answer:
    "PDFoctopus joins several PDFs into one file, in the order you choose, and it can split a PDF into smaller ones too. It's free, and your PDFs stay on your device.",
  mini: "merge",
  steps: [
    "Open the PDF you want to start with. If one of them has bookmarks, links or a form, start with that one.",
    "Go to **Pages** at the bottom and press **Merge**.",
    "Press **Choose PDFs…** and pick the files to add. Use the arrows beside each name to put them in order.",
    "Press **Add pages**. They go at the end unless you pick another place under **Where**.",
    "Look through the pages, then use **Save as** to save the result as a new file.",
  ],
  sections: [
    {
      title: "Start with the file that has the most in it",
      text: [
        "The PDF you open first keeps its bookmarks, links, comments and form fields. The files you add bring only their pages: the text, pictures and drawings on them. Their links stop working, and their bookmarks, comments and form fields don't come along.",
        "If you're adding a filled-in form, open it by itself first, press Flatten form in the Fill job and save a copy. That makes the answers part of the page, so they come through when you merge the copy.",
      ],
    },
    {
      title: "Splitting a PDF into smaller files",
      text: [
        "Press Split in the Pages job. You can type the pages you want, like 1-3, 5, 8-, and each part between commas becomes its own file. Or you can cut the PDF every few pages, or save every page as its own file.",
        "If you only need a few pages, select them in the thumbnail list and press Extract. That saves them as one new PDF. The file you have open doesn't change either way.",
      ],
    },
    {
      title: "Putting pages in the right order",
      text: [
        "Drag a thumbnail to move a page. To move several, Ctrl-click them first, or press Move and type the page number they should go to. You can also rotate pages, delete them or add a blank one, and undo any of it.",
      ],
    },
  ],
  limits: [
    "It can't bring over links, bookmarks, comments or form fields from the files you add. Highlights and signatures placed on top of a page in PDFoctopus are left behind too.",
    "The same things are missing from the new files when you split or extract. The PDF you split still has them.",
    "A digital signature in a file you add, split or extract from doesn't carry over to the new file.",
    "You can't add a password-protected PDF without its password.",
  ],
  faq: [
    {
      q: "Are my PDFs uploaded when I merge them?",
      a: "No. Merging and splitting happen on your own device, in the web app and in the Windows and Linux apps.",
    },
    {
      q: "Can I merge a Word file with a PDF?",
      a: "Turn the Word file into a PDF first, save it, then merge it like any other. In the web app, that conversion sends the Word file to PDFoctopus's server, and it asks you each time before it does. The Windows app uses the Microsoft Office on your PC instead.",
    },
    {
      q: "Can I put a PDF in the middle of another one?",
      a: "Yes. Go to the page you want it to follow, press Insert PDF in the Pages job and choose the file. It goes after the page you're on unless you pick another place.",
    },
    {
      q: "Where do the files go when I split a PDF?",
      a: "In the desktop app, and in browsers that let you pick a folder, you choose one and they're all saved there. Other browsers download them. The page numbers are in each file's name.",
    },
  ],
  guide: "pages",
  related: ["compress-pdf", "edit-pdf-text", "password-protect-pdf"],
} satisfies ToolPage;
