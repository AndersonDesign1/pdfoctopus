// SPDX-License-Identifier: AGPL-3.0-or-later

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

// The service worker is registered once a PDF engine has loaded successfully, not on a
// failed load (see serviceWorker.ts and startEngine in App.tsx).
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
