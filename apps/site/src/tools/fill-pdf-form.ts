// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ToolPage } from "./index";

export default {
  slug: "fill-pdf-form",
  name: "Fill in PDF forms",
  title: "Fill in a PDF form for free | PDFoctopus",
  description:
    "Type into the fields of a PDF form, tick boxes, choose from lists and save it. PDFoctopus is free, and what you fill in stays on your device.",
  h1: "Fill in a PDF form",
  answer:
    "PDFoctopus lets you fill in a PDF form by clicking its fields and typing, ticking or choosing, then saving the file. It's free, and your answers stay on your device.",
  mini: "forms",
  steps: [
    "Press **Open a PDF** and choose your form. If it has fields, a message tells you so.",
    "Click a field and type. Press Tab to go to the next one.",
    "Tick the checkboxes, and choose from the dropdowns and lists.",
    "Press **Save**. Or use **Save as**, under the ⋯ button, to keep the empty form and make a filled-in copy.",
  ],
  sections: [
    {
      title: "When there's nothing to click",
      text: [
        "Some forms only look like forms. They're a page with lines and boxes printed on it, or a scan, and there are no real fields inside. You can still fill one in. Pick Edit in the bar at the bottom, choose Text box, and put your answers where they belong.",
        "If you'll use the same form again, you can add real fields to it. Pick Fill, then choose what to add: a text field, checkbox, radio button, dropdown, date or signature field.",
      ],
    },
    {
      title: "Before you send it back",
      text: [
        "A saved form can still be changed by whoever opens it. If your answers should be final, pick Fill and press Flatten form. That turns the fields into ordinary page content, so nobody can type in them any more.",
        "Flattening includes the empty fields, so check you've finished first. If someone else still has a part to fill in, don't flatten it. You can undo it with Ctrl+Z while the file is still open.",
      ],
    },
    {
      title: "Signing the form",
      text: [
        "Clicking a signature field won't let you type in it. Use Sign instead, where you can draw your signature, type it or upload a picture of it, then place it on the page. If you've been asked for a digital signature made with a certificate, choose Digital ID in the same place.",
      ],
    },
  ],
  limits: [
    "Forms made only in a format called XFA can't be filled in. The app tells you when you open one. The page may show nothing but a message asking for Adobe Reader.",
    "Scripts inside a form don't run. Totals don't add themselves up and answers aren't checked, so work those out yourself.",
    "Buttons in a form, such as Submit or Reset, don't do anything here. Save the file and send it yourself.",
    "Fields the form marks as read-only can't be changed.",
  ],
  faq: [
    {
      q: "Why can't I type in my PDF form?",
      a: "It may have no real fields, only printed lines. In that case, add your answers with Text box. The field could also be read-only, or the form could be an XFA form, which PDFoctopus can't fill in.",
    },
    {
      q: "Are my answers uploaded anywhere?",
      a: "No. The form is opened, filled in and saved on your device. That's true in the web app and in the Windows and Linux apps.",
    },
    {
      q: "Can I fill in part of a form and finish it later?",
      a: "Yes. Save it, and open the same file again when you're ready. The fields stay open for changes unless you flatten the form.",
    },
    {
      q: "Can I make my own fillable PDF form?",
      a: "Yes. Open a PDF and use the Fill tools to add fields to it. You can add most kinds, but not list boxes or buttons yet. Edit fields lets you change or delete one.",
    },
  ],
  guide: "forms",
  related: ["sign-pdf", "edit-pdf-text", "password-protect-pdf"],
} satisfies ToolPage;
