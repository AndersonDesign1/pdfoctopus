// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the open document is: its pages, labels, metadata, form and security.

import { readPageLabels } from "../pageLabels";
import type { EngineContext } from "./context";
import { formInfo } from "./formFilling";
import { securityInfo } from "./passwords";
import { countRedactionMarks } from "./redaction";
import type { DocumentInfo, DocumentMetadata, PageSize } from "./types";

export function documentInfo(ctx: EngineContext): DocumentInfo {
  const doc = ctx.requireDoc();
  const pageCount = doc.countPages();
  const pages: PageSize[] = [];
  const labels: (string | null)[] = [];
  let anyLabel = false;
  // Read here rather than with page.getLabel(), whose lookup a crafted file can make hang.
  const pdf = doc.asPDF();
  const read = pdf ? readPageLabels(pdf) : null;
  for (let i = 0; i < pageCount; i++) {
    const page = doc.loadPage(i);
    try {
      const [x0, y0, x1, y1] = page.getBounds();
      pages.push({ width: x1 - x0, height: y1 - y0 });
      const label = read?.[i];
      // Only labels that differ from the page number count.
      const real = label && label !== String(i + 1) ? label : null;
      if (real) {
        anyLabel = true;
      }
      labels.push(real);
    } finally {
      page.destroy();
    }
  }
  return {
    pageCount,
    pages,
    labels: anyLabel ? labels : labels.map(() => null),
    metadata: metadata(ctx),
    redactionMarks: countRedactionMarks(ctx),
    form: formInfo(ctx),
    redacted: ctx.redacted,
    security: securityInfo(ctx),
  };
}

function metadata(ctx: EngineContext): DocumentMetadata {
  const doc = ctx.requireDoc();
  const get = (key: string) => {
    const value = doc.getMetaData(key)?.trim();
    return value ? value : undefined;
  };
  const encryption = get("encryption");
  return {
    title: get("info:Title"),
    author: get("info:Author"),
    subject: get("info:Subject"),
    keywords: get("info:Keywords"),
    creator: get("info:Creator"),
    producer: get("info:Producer"),
    creationDate: get("info:CreationDate"),
    modificationDate: get("info:ModDate"),
    format: get("format"),
    encryption: encryption && encryption !== "None" ? encryption : undefined,
  };
}
