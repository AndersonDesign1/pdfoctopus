// SPDX-License-Identifier: AGPL-3.0-or-later

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { openExternalLinksInBrowser } from "./externalLinks";
import "./styles.css";
import { loadFonts } from "./ui/fonts";
import { takeKeyboardAfterFilePicker } from "./windowFocus";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Missing #root element");
}

// Inter and Outfit, as on the landing page (ui/fonts.ts).
loadFonts();

// Desktop app only: links to web pages open in the default browser (externalLinks.ts).
openExternalLinksInBrowser();

// Desktop app only: shortcuts and typing work straight after choosing a file (windowFocus.ts).
takeKeyboardAfterFilePicker();

// The service worker is registered once a PDF engine has loaded successfully, not on a
// failed load (see serviceWorker.ts and startEngine in session/documentSession.ts).
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
