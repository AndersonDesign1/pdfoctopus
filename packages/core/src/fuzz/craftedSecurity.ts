// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hostile signatures and encryption.

import type { CraftedCase } from "./craftedParts";
import { PAGE } from "./craftedParts";
import { onePage, rawPdf } from "./rawPdf";

export function signatureCases(): CraftedCase[] {
  const signed = (sig: string, field = "") => {
    const objects = onePage("");
    objects[0] = "<</Type /Catalog /Pages 2 0 R /AcroForm <</Fields [6 0 R] /SigFlags 3>>>>";
    objects[2] = `<<${PAGE} /Contents 4 0 R /Annots [6 0 R]>>`;
    return rawPdf([
      ...objects,
      `<</Type /Annot /Subtype /Widget /FT /Sig /T (Sig1) /Rect [0 0 0 0] /P 3 0 R /V 7 0 R ${field}>>`,
      sig,
    ]);
  };
  return [
    [
      "sig-byterange-garbage",
      () =>
        signed(
          "<</Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 -1 99999999999 -5] /Contents <3082000102>>>",
        ),
    ],
    [
      "sig-byterange-many",
      () => signed(`<</Type /Sig /ByteRange [${"0 1 ".repeat(20_000)}] /Contents <00>>>`),
    ],
    [
      "sig-byterange-wrong-types",
      () => signed("<</Type /Sig /ByteRange [(a) /b [1] null] /Contents (not hex)>>"),
    ],
    [
      "sig-contents-huge",
      () => signed(`<</Type /Sig /ByteRange [0 10 20 30] /Contents <${"30".repeat(600_000)}>>>`),
    ],
    [
      "sig-contents-bad-der",
      () =>
        signed(
          "<</Type /Sig /SubFilter /adbe.pkcs7.detached /ByteRange [0 100 200 50] /Contents <3084ffffffff0201>>>",
        ),
    ],
    [
      "sig-reference-loop",
      () =>
        signed(
          "<</Type /Sig /ByteRange [0 1 2 3] /Contents <00> /Reference [<</TransformMethod /DocMDP /TransformParams 7 0 R /Data 7 0 R>>] /Prop_Build 7 0 R>>",
        ),
    ],
    ["sig-value-not-dict", () => signed("[1 2 3]")],
    ["sig-value-is-field", () => signed("6 0 R")],
    [
      "sig-field-lock-loop",
      () => signed("<</Type /Sig /ByteRange [0 1 2 3] /Contents <00>>>", "/Lock 6 0 R /SV 6 0 R"),
    ],
    [
      "sig-perms-loop",
      () => {
        const bytes = signed("<</Type /Sig /ByteRange [0 1 2 3] /Contents <00>>>");
        const text = new TextDecoder("latin1").decode(bytes);
        return Uint8Array.from(
          text.replace("/SigFlags 3>>", "/SigFlags 3>> /Perms <</DocMDP 7 0 R /UR3 1 0 R>>"),
          (c) => c.charCodeAt(0),
        );
      },
    ],
  ];
}

export function encryptionCases(): CraftedCase[] {
  const enc = (
    dict: string,
    id = "/ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>]",
  ) =>
    rawPdf([...onePage("BT /F1 12 Tf 10 10 Td (secret) Tj ET"), dict], {
      trailer: `/Encrypt 6 0 R ${id}`,
    });
  const o32 = `<${"ab".repeat(32)}>`;
  return [
    [
      "encrypt-v5-garbage",
      () =>
        enc(
          `<</Filter /Standard /V 5 /R 6 /Length 256 /O <${"00".repeat(48)}> /U <${"11".repeat(48)}> /OE <00> /UE <> /Perms <ff> /P -4 /CF <</StdCF <</CFM /AESV3 /Length 32>>>> /StmF /StdCF /StrF /StdCF>>`,
        ),
    ],
    ["encrypt-unknown-filter", () => enc("<</Filter /NoSuchHandler /V 9 /R 99>>")],
    ["encrypt-not-a-dict", () => enc("(locked)")],
    [
      "encrypt-length-huge",
      () => enc(`<</Filter /Standard /V 2 /R 3 /Length 2147483647 /O ${o32} /U ${o32} /P -1>>`),
    ],
    [
      "encrypt-length-odd",
      () => enc(`<</Filter /Standard /V 2 /R 3 /Length 41 /O ${o32} /U ${o32} /P -1>>`),
    ],
    ["encrypt-short-o-u", () => enc("<</Filter /Standard /V 1 /R 2 /O <00> /U <> /P (x)>>")],
    [
      "encrypt-cf-loop",
      () =>
        enc(
          `<</Filter /Standard /V 4 /R 4 /Length 128 /O ${o32} /U ${o32} /P -1 /CF 6 0 R /StmF /StdCF /StrF /Identity>>`,
        ),
    ],
    [
      "encrypt-no-id",
      () => enc(`<</Filter /Standard /V 2 /R 3 /Length 128 /O ${o32} /U ${o32} /P -1>>`, ""),
    ],
    [
      "encrypt-id-wrong-type",
      () => enc(`<</Filter /Standard /V 2 /R 3 /Length 128 /O ${o32} /U ${o32} /P -1>>`, "/ID 5"),
    ],
    [
      "encrypt-cfm-unknown",
      () =>
        enc(
          `<</Filter /Standard /V 4 /R 4 /Length 128 /O ${o32} /U ${o32} /P -1 /CF <</StdCF <</CFM /Nope /Length -9>>>> /StmF /StdCF /StrF /StdCF>>`,
        ),
    ],
    [
      "encrypt-public-key",
      () =>
        enc("<</Filter /Adobe.PubSec /SubFilter /adbe.pkcs7.s5 /V 4 /Recipients [<3082ffff>]>>"),
    ],
  ];
}
