// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ReactNode } from "react";

export const SOURCE_CODE_URL = "https://github.com/AndersonDesign1/pdfoctopus";
/** The user guide and privacy statement, as they are on `main` (docs/ in the repository). */
export const USER_GUIDE_URL = `${SOURCE_CODE_URL}/blob/main/docs/user-guide.md`;
export const PRIVACY_URL = `${SOURCE_CODE_URL}/blob/main/docs/PRIVACY.md`;

/**
 * App footer. The "Source code" link is required by the AGPL network clause. `children` go
 * after the links (the desktop app's update settings).
 */
export function Footer({ children }: { children?: ReactNode }) {
  return (
    <footer className="pdfo-footer">
      <span>PDFoctopus · Free and open source (AGPL-3.0-or-later)</span>
      <a href={SOURCE_CODE_URL} target="_blank" rel="noreferrer">
        Source code
      </a>
      <a href={USER_GUIDE_URL} target="_blank" rel="noreferrer">
        Help
      </a>
      <a href={PRIVACY_URL} target="_blank" rel="noreferrer">
        Privacy
      </a>
      {children}
    </footer>
  );
}
