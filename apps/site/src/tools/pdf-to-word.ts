// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ToolPage } from "./index";

export default {
  slug: "pdf-to-word",
  name: "PDF to Word",
  title: "PDF to Word, free and on your device | PDFoctopus",
  description:
    "Turn a PDF into a Word document you can edit, without uploading it. It's free and still a beta, so here's what works and what doesn't.",
  h1: "Turn a PDF into a Word document",
  answer:
    "PDFoctopus can turn a PDF into a Word document you can edit, for free and without uploading it. It's still a beta, so plain pages of text suit it best and you should check the result.",
  mini: "annotate",
  steps: [
    "Open the web app or the desktop app and drop your PDF in.",
    "Open **More** at the top and choose **Export**.",
    "Pick **Word document (beta)**, then choose which pages you want.",
    "Leave **File type** on **Word (.docx)**, or switch to **OpenDocument (.odt)** if that's what your program uses.",
    "Press **Export**, then read through the new document before you rely on it.",
  ],
  sections: [
    {
      title: "What you get in the document",
      text: [
        "The text comes through as paragraphs, with its fonts, sizes, bold and italic. Pictures come too. Text colours don't, so coloured headings lose their colour.",
        "Headers, footers and page numbers turn into ordinary text, so you may want to tidy those up in the new document.",
      ],
    },
    {
      title: "Tables and columns need a second look",
      text: [
        "This is where the beta shows. Tables, columns, text boxes and forms may come through as plain text, or only roughly like the original. Compare them with the PDF, especially if there are numbers in them.",
        "If you only need to change a few words, it may be easier to edit the text in the PDF itself and skip Word.",
      ],
    },
    {
      title: "The work happens on your device",
      text: [
        "The web app and the desktop app both make the Word document on your own device. Your PDF isn't uploaded, and it works offline too. In the web app, you need one visit online first so it can load.",
      ],
    },
  ],
  limits: [
    "It can't read scanned pages. There's no text recognition yet, so a scan ends up as a picture in the document.",
    "It can't promise the same layout, above all with tables, columns, text boxes and forms.",
    "It doesn't keep text colours, or copy lines and shapes.",
    "It leaves out pictures it can't read, and tells you how many when it's done.",
    "It doesn't bring over anything placed on top of the page: comments, highlights, form answers and signatures. For a filled-in form, press Flatten form in the Fill job first.",
  ],
  faq: [
    {
      q: "Can I convert a scanned PDF to Word?",
      a: "Not into text you can edit. You'll get a picture of each scanned page in the document, because PDFoctopus can't recognise text in pictures yet.",
    },
    {
      q: "Can I convert just a few pages?",
      a: "Yes. In the Export window, choose the page you're on or type the ones you want, like 1-3, 5.",
    },
    {
      q: "Does it work with a password-protected PDF?",
      a: "Yes, if you know the password. The Word document won't have a password on it. If the PDF doesn't allow copying, you'll also need its permissions password, which you enter in Password under Protect.",
    },
    {
      q: "Will it change my PDF?",
      a: "No. You get a separate document and the PDF stays as it is. Text you've edited and pages you've moved or rotated are included, even if you haven't saved yet.",
    },
  ],
  guide: "pdf-to-word-beta",
  related: ["edit-pdf-text", "fill-pdf-form", "compress-pdf"],
} satisfies ToolPage;
