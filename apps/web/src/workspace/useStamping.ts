// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Sign job: signatures, initials, dates, stamps and pictures are first placed on the page,
// then applied. A digital ID signs the file itself, in a box placed the same way.

import type { DocumentInfo, PdfWorkerClient } from "@pdfoctopus/core";
import { askUser } from "../askUser";
import { loadSigning } from "../offline";
import { NO_HISTORY } from "../session/documentSession";
import type { CertificateChoice } from "../sign/CertificatePanel";
import { signatureBoxLines, signingTimeText } from "../sign/certificate";
import { clampRect, formatToday, initialRect } from "../sign/ink";
import type { ChosenStamp } from "../sign/StampDialog";
import type { StampImage } from "../sign/stampImage";
import { certificateToStamp, dateToStamp, pictureToImage } from "../sign/stampImage";
import { desktopTransport, serverName } from "../sign/timestamp";
import type { WorkspaceContext } from "./context";
import type { PendingStamp } from "./useDocumentView";

export const STAMP_NOUN: Record<PendingStamp["kind"], string> = {
  certificate: "digital signature",
  signature: "signature",
  initials: "initials",
  date: "date",
  stamp: "stamp",
  image: "image",
};

type Box = [number, number, number, number];
type Where = { field: string } | { rect: Box };

function boxOf({ left, top, width, height }: PendingStamp["rect"]): Box {
  return [left, top, left + width, top + height];
}

/**
 * Why the file can't be signed with a digital ID yet, if so. Signing appends to the file, so it
 * can't follow anything that makes the next save rewrite it. Said before the box is placed (the
 * engine checks too).
 */
export function signingBlocker(info: DocumentInfo): string | null {
  if (info.redacted) {
    return "Redactions were applied, so the whole file has to be rewritten first. Save it, open the saved file and sign that.";
  }
  if (info.security.pending !== "none") {
    return "A password change is waiting to be saved, which rewrites the whole file. Save it (or undo the change) first, then sign.";
  }
  if (info.security.encrypted) {
    return "Signing a file that has a password isn't supported yet. Remove the password, save, and sign the saved file.";
  }
  return null;
}

/**
 * Prepare the file and make its signature here, with the key, which never leaves the browser.
 * Null when a timestamp was asked for, couldn't be had, and the user won't do without.
 */
async function makeSignature(
  pdf: PdfWorkerClient,
  choice: CertificateChoice,
  page: number,
  where: Where,
): Promise<{ signature: Uint8Array; timestamped: boolean } | null> {
  const sign = await loadSigning();
  const now = new Date();
  // The engine saves the file with room for the signature (more if a timestamp server
  // sends a bigger answer than expected, in which case it's prepared again).
  const prepare = (signatureSize: number) =>
    pdf.prepareSignature({
      page,
      ...where,
      signer: choice.identity.name,
      dateText: signingTimeText(now),
      signingTime: now.getTime(),
      reason: choice.reason,
      location: choice.location,
      signatureSize,
    });
  const server = choice.timestamp;
  if (server) {
    try {
      const signature = await sign.signWithRoom(choice.identity, prepare, {
        send: desktopTransport(server),
        roots: sign.tsaRoots()[server],
        serverName: serverName(server),
      });
      return { signature, timestamped: true };
    } catch (err) {
      if (!(err instanceof sign.TimestampError)) {
        throw err;
      }
      // Never drop a timestamp the user asked for without asking.
      const without = await askUser(
        `${err.message}\n\nSign without a timestamp? The signature is still valid, but has no trusted time.`,
      );
      if (!without) {
        return null;
      }
    }
  }
  return { signature: await sign.signWithRoom(choice.identity, prepare), timestamped: false };
}

export function useStamping({ session, view, dialogs }: WorkspaceContext) {
  const { pending, setPending, applyEdit } = view;

  /** Show a stamp on the current page, ready to be dragged into place. */
  function startPlacing(
    kind: PendingStamp["kind"],
    image: StampImage,
    more: Pick<PendingStamp, "text" | "textStamp" | "certificate"> = {},
  ) {
    // The page shown now: a picture may have taken a moment to read, and the view moved on.
    const page = view.pageRef.current;
    const size = session.doc?.info.pages[page];
    if (!size) {
      return;
    }
    // In the middle of what's on screen, not of the whole page, which may be mostly scrolled away.
    const centre = view.viewer.current?.visibleCentre(page) ?? undefined;
    const rect = initialRect(size, image.width / image.height, kind, centre);
    view.pick(); // Placing a stamp and drawing don't mix.
    setPending({ kind, image, page, rect, ...more });
    session.say(
      `Drag your ${STAMP_NOUN[kind]} into place, or click where it should go. ` +
        "Press Apply (or Enter) when it's right.",
    );
  }

  /** Read a picture and start placing it on the current page. */
  async function placePicture(file: File) {
    const startedWith = session.doc;
    if (!startedWith) {
      return;
    }
    // Everything else waits while the picture is read (a big photo takes a moment), so no
    // note, stamp or edit can start and then be swept away when it's ready.
    const image = await session.exclusive(async () => {
      session.say(`Reading ${file.name}…`);
      try {
        return await pictureToImage(file);
      } catch (err) {
        session.say(err instanceof Error ? err.message : `${file.name} couldn't be read.`);
      }
    });
    // Not if the document was closed or replaced meanwhile: the picture isn't for this one.
    // No description from the file: its name could say more than the reader should see.
    if (image && session.doc === startedWith) {
      startPlacing("image", image);
    }
  }

  function placeDate() {
    const text = formatToday();
    const image = dateToStamp(text, "#111111");
    if (image) {
      startPlacing("date", image, { text });
    }
  }

  function placeTextStamp({ image, text, detail, color }: ChosenStamp) {
    dialogs.close("stamp");
    startPlacing("stamp", image, { textStamp: { text, detail, color } });
  }

  function placeSignature(kind: "signature" | "initials", image: StampImage) {
    dialogs.close("sign");
    startPlacing(kind, image);
  }

  /** Move the pending stamp to where the user clicked, on whichever page, keeping its size. */
  function moveTo(index: number, point: { x: number; y: number }) {
    const size = session.doc?.info.pages[index];
    if (!pending || !size) {
      return;
    }
    const { width, height } = pending.rect;
    const rect = { left: point.x - width / 2, top: point.y - height / 2, width, height };
    setPending({ ...pending, page: index, rect: clampRect(rect, size) });
  }

  /** Open the Sign dialog, and look up the empty signature fields a digital ID could sign. */
  function openSign(what: "signature" | "initials") {
    dialogs.open({ kind: "sign", what, fields: null });
    if (what === "initials") {
      return;
    }
    const startedWith = session.doc;
    session
      .engine()
      .signatureFields()
      .then(
        (fields) => {
          if (session.doc === startedWith) {
            dialogs.change("sign", { fields: fields.filter((f) => !f.signed && !f.readOnly) });
          }
        },
        // Signing in a new box still works.
        () => dialogs.change("sign", { fields: [] }),
      );
  }

  /** Signing with a digital ID was chosen: sign the field, or place a new box first. */
  function chooseCertificate(choice: CertificateChoice) {
    dialogs.close("sign");
    const { doc } = session;
    const blocker = doc ? signingBlocker(doc.info) : null;
    if (blocker) {
      session.say(`Can't sign yet: ${blocker}`);
      return;
    }
    if (choice.field) {
      const { page, name } = choice.field;
      void signWithCertificate(choice, page, { field: name });
      return;
    }
    const lines = signatureBoxLines(
      choice.identity.name,
      signingTimeText(new Date()),
      choice.reason,
      choice.location,
    );
    startPlacing("certificate", certificateToStamp(lines), { certificate: choice });
  }

  /**
   * Sign with a digital ID: the engine adds the field and room for the signature, the
   * signature is made here, and the engine writes it in. The signed file becomes the document;
   * Save writes it.
   */
  function signWithCertificate(choice: CertificateChoice, page: number, where: Where) {
    return session.run("sign with your digital ID", async (pdf) => {
      session.say(choice.timestamp ? "Signing and getting a timestamp…" : "Signing…");
      const made = await makeSignature(pdf, choice, page, where);
      if (!made) {
        session.say("Not signed: the timestamp couldn't be added.");
        return;
      }
      const result = await pdf.finishSignature(made.signature);
      setPending(undefined);
      const how =
        made.timestamped && choice.timestamp
          ? `, timestamped by ${serverName(choice.timestamp)}`
          : "";
      // Signing can't be undone (the engine starts a new history from the signed file).
      applyEdit(
        { info: result.info, history: NO_HISTORY },
        `Signed page ${page + 1} with ${choice.identity.name}'s digital ID${how}. Save to keep it. ` +
          "It can't be undone; to drop it, close the file without saving.",
        { scrollTo: page },
      );
      void session.checkSignatures();
    });
  }

  function apply() {
    const stamp = pending;
    if (!stamp) {
      return;
    }
    const { kind, page, textStamp } = stamp;
    const rect = boxOf(stamp.rect);
    if (kind === "certificate") {
      if (stamp.certificate) {
        void signWithCertificate(stamp.certificate, page, { rect });
      }
      return;
    }
    void session.run(`add the ${STAMP_NOUN[kind]}`, async (pdf) => {
      const result =
        kind === "stamp" && textStamp
          ? await pdf.addTextStamp({ page, rect, ...textStamp })
          : await pdf.addImageStamp({
              page,
              rect,
              // A copy: the bytes are handed over to the worker, and a saved image may be reused.
              image: stamp.image.png.slice(),
              kind: kind === "stamp" ? "image" : kind,
              text: stamp.text,
            });
      setPending(undefined);
      const where = `page ${page + 1}`;
      applyEdit(
        result,
        kind === "signature"
          ? `Signed ${where}. Save to keep it.`
          : `Added the ${STAMP_NOUN[kind]} to ${where}. Save to keep it.`,
      );
    });
  }

  function cancel() {
    setPending(undefined);
    session.say("");
  }

  return {
    placePicture,
    placeDate,
    placeTextStamp,
    placeSignature,
    moveTo,
    openSign,
    chooseCertificate,
    apply,
    cancel,
  };
}
