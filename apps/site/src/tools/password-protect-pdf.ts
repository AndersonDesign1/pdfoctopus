// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ToolPage } from "./index";

export default {
  slug: "password-protect-pdf",
  name: "Password-protect PDFs",
  title: "Password-protect a PDF for free | PDFoctopus",
  description:
    "Add a password to a PDF, limit printing or copying, or remove a password you know. It's free, and the file stays on your device.",
  h1: "Put a password on a PDF",
  answer:
    "PDFoctopus can lock a PDF so it only opens with a password you choose. It's free, and your file and its password stay on your device.",
  mini: "protect",
  steps: [
    "Open the web app or the desktop app and drop your PDF in.",
    "Pick **Protect** in the dock at the bottom, then **Password**.",
    "Leave **Require a password to open the file** ticked and type your password twice.",
    "Press **Protect**. Nothing has changed in your file yet.",
    "Open **More** at the top and choose **Save as** to save a locked copy, or press **Save** if you don't need the unlocked one.",
  ],
  sections: [
    {
      title: "Stopping people opening it, or just limiting them",
      text: [
        "A password to open the file is the strong kind. The PDF is encrypted with AES-256, and it won't open without the password.",
        "You can also tick “Limit what people can do with it”. That lets you turn off things like printing, copying text or changing the content, and you set a second password for changing those limits later. Most apps respect the limits, but they can't stop someone determined. If the content is private, use a password to open the file.",
      ],
    },
    {
      title: "Taking a password off again",
      text: [
        "Open the PDF with its password, go back to Password under Protect, press “Remove password” and save. If the file also limits what you can do, you'll need its permissions password first. That's a different password from the one that opens it.",
      ],
    },
    {
      title: "A password and a digital signature don't mix yet",
      text: [
        "PDFoctopus can't add a digital signature to a file that has a password. If you sign first and add the password after, the signature stops being valid, because adding a password rewrites the whole file. For now you'll have to pick one. This is only about signing with a Digital ID certificate, not a signature you draw or type.",
      ],
    },
  ],
  limits: [
    "It can't recover a forgotten password. Keep it somewhere safe before you save.",
    "It can't open a locked PDF if you don't know the password.",
    "It can't keep a digital signature valid when you add or remove a password.",
    "Passwords can't contain a comma.",
  ],
  faq: [
    {
      q: "Is my PDF uploaded when I add a password?",
      a: "No. The password is added on your own device, in the web app and in the desktop app. Neither the PDF nor the password is sent anywhere.",
    },
    {
      q: "I forgot the password. Can you get it back?",
      a: "No. The password isn't sent to us, and there's no way to recover it. If you still have a copy from before you locked it, use that.",
    },
    {
      q: "Can I stop people printing or copying, but still let them open it?",
      a: "Yes. Untick “Require a password to open the file”, tick “Limit what people can do with it”, and untick Print or Copy text and pictures. You'll set a permissions password too. It's a request that most apps follow, not a lock.",
    },
    {
      q: "I pressed Protect, so why does my file still open without a password?",
      a: "The password goes on when you save. If you used Save as, the original is still unlocked, so check you're opening the new copy.",
    },
  ],
  guide: "password-compress-export-and-new-pdfs",
  related: ["redact-pdf", "sign-pdf", "compress-pdf"],
} satisfies ToolPage;
