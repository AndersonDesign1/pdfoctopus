// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ToolPage } from "./index";

export default {
  slug: "sign-pdf",
  name: "Sign PDFs",
  title: "Sign a PDF for free, on your own device | PDFoctopus",
  description:
    "Draw, type or upload your signature and place it on a PDF with PDFoctopus, or sign with a digital ID. It's free and the PDF stays on your device.",
  h1: "Sign a PDF",
  answer:
    "PDFoctopus lets you draw, type or upload your signature and put it anywhere on a PDF, for free. If you have a digital ID, you can sign with that too, and the PDF stays on your device either way.",
  mini: "sign",
  steps: [
    "Open your PDF. Pick **Sign** in the dock at the bottom, then press **Sign** in the row of tools above it.",
    "Choose **Draw**, **Type** or **Upload** and make your signature. Tick **Remember on this device** if you'd like to use it again.",
    "Press **Place signature**. Drag it to the right spot and pull the corner to resize it.",
    "Press **Apply** to put it on the page. **Initials** and **Date** are placed the same way.",
    "Press **Save**.",
  ],
  sections: [
    {
      title: "A drawn signature or a digital ID?",
      text: [
        "A drawn, typed or uploaded signature is a picture on the page. It looks like your signature, but it doesn't prove who put it there or show whether the file was changed later.",
        "A digital ID is a certificate file, ending in .p12 or .pfx, that you get from a certificate provider. Signing with one records the name on the certificate and lets people check whether the file was changed afterwards. If someone has asked you to sign, ask them which kind they need.",
      ],
    },
    {
      title: "Signing with a certificate file",
      text: [
        "Open the Digital ID tab in the same window, choose your file, type its password and press Open digital ID. You can sign an empty signature field if the PDF has one, or place a new box on the page. The certificate file and its password are only used on your device, and they aren't stored.",
        "Do your other edits first and sign last. You can't undo a digital signature, though you can close the file without saving to drop it.",
      ],
    },
    {
      title: "If the PDF is already signed",
      text: [
        "When you open a PDF that has digital signatures, a bar at the top tells you how they check out. Open Signatures to see who signed, when, and what was changed afterwards.",
        "Most edits are added to the end of the file, so an earlier signature can still be checked, and your changes show up as made after it. Applying redactions or changing the password rebuilds the file, and that breaks the digital signatures in it.",
      ],
    },
  ],
  limits: [
    "It can't give you a digital ID. You need to get one from a certificate provider.",
    "It can't use a digital ID on a PDF that has a password. Remove the password, save, then sign the saved file.",
    "It doesn't confirm a signer's identity. It shows the name on the certificate, but doesn't check it against a list of trusted certificates.",
    "It can't add a trusted timestamp in the browser. The desktop app can, if you turn that on when you sign with a digital ID.",
  ],
  faq: [
    {
      q: "Can I use a photo of my signature?",
      a: "Yes. Sign on plain paper, take a photo and pick it in the Upload tab. Leave Remove the paper background ticked to keep just the ink.",
    },
    {
      q: "Is my PDF uploaded when I sign it?",
      a: "No. You sign and save it on your own device, in the web app and in the desktop app.",
    },
    {
      q: "Where is my saved signature kept?",
      a: "On your device, and only if you ticked Remember on this device. To remove it, open the Sign window and click the ✕ next to it.",
    },
    {
      q: "Can I move my signature after I've placed it?",
      a: "Yes, if you drew, typed or uploaded it. Select it on the page, then drag it, resize it from the corner or delete it.",
    },
  ],
  guide: "signing",
  related: ["fill-pdf-form", "password-protect-pdf", "edit-pdf-text"],
} satisfies ToolPage;
