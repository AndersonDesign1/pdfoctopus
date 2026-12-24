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
    "Open the PDF you want to start with. If one of them is digitally signed, start with that one.",
    "Go to **Pages** at the bottom and press **Merge**.",
    "Press **Choose PDFs…** and pick the files to add. Use the arrows beside each name to put them in order.",
    "Press **Add pages**. They go at the end unless you pick another place under **Where**.",
    "Look through the pages, then use **Save as** to save the result as a new file.",
  ],
  sections: [
    {
      title: "What comes along with the pages",
      text: [
        "Everything you'd expect to see: the text and pictures, and also comments, highlights, form answers and any signature you drew or typed on the page. Web links keep working, and the files' bookmarks are added after the ones you already have.",
        "If two forms both have a field called Name, they each keep their own answer. PDFoctopus gives the second one a slightly different name behind the scenes, because fields with the same name always show the same thing.",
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
    "It can't copy a digital signature, the kind made with a certificate. Those only count in the file that was signed, so they're left out when you merge, split or extract. The signed file itself doesn't change.",
    "A link to a page that you didn't copy is dropped, because there's nowhere for it to go.",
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
