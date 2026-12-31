// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The app around the documents: the settings they share, opening files, updates, and asking
// before unsaved work is lost. What's done to a document is in workspace/, and what a document
// is made of in session/.

import type { RgbColor } from "@pdfoctopus/core";
import { Footer } from "@pdfoctopus/ui";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { ToolId } from "./annotate/tools";
import { warnBeforeClosing } from "./closeWarning";
import type { OfficeAvailability } from "./office/convert";
import {
  acceptList,
  canConvertOffice,
  dropHint,
  NO_OFFICE,
  officeAvailability,
  SERVER_OFFICE,
} from "./office/convert";
import { holdTabLock } from "./recovery/recoveryTab";
import { DocumentSession } from "./session/documentSession";
import { messageOf } from "./session/messages";
import { useObserved } from "./session/observable";
import { openFile, restoreRecovered } from "./session/opening";
import { RecoveryOffers } from "./session/recoveryOffers";
import type { AppShell } from "./shell/appShell";
import { UpdateSettings } from "./shell/UpdateNotice";
import { useFilePicker } from "./shell/useFilePicker";
import { useOffline } from "./shell/useOffline";
import { useStartupFile } from "./shell/useStartupFile";
import { useUpdates } from "./shell/useUpdates";
import { useDarkPages } from "./ui/darkPages";
import { Tips } from "./ui/Tips";
import type { Theme } from "./ui/theme";
import { THEMES, useTheme } from "./ui/theme";
import { DocumentWorkspace } from "./workspace/DocumentWorkspace";

/** Desktop app: which Office apps can convert Word, Excel and PowerPoint files on this PC. */
function useOfficeApps(): OfficeAvailability {
  const [apps, setApps] = useState<OfficeAvailability>(NO_OFFICE);
  useEffect(() => {
    let current = true;
    void officeAvailability().then((found) => current && setApps(found));
    return () => {
      current = false;
    };
  }, []);
  return apps;
}

export function App() {
  const [recovery] = useState(() => new RecoveryOffers());
  const [session] = useState(() => new DocumentSession(recovery));
  const { checked } = useObserved(recovery);
  const { busy, generation } = useObserved(session);

  useEffect(() => {
    holdTabLock();
    void recovery.refresh();
    session.start();
  }, [recovery, session]);

  const { unsaved } = session;
  useEffect(() => {
    if (!unsaved) {
      return;
    }
    return warnBeforeClosing(() =>
      session.alert(
        "PDFoctopus stayed open because you have unsaved changes. Save them, then close it.",
      ),
    );
  }, [unsaved, session]);

  const [theme, setTheme] = useTheme();
  const [darkPages, setDarkPages] = useDarkPages();
  const [sidebar, setSidebar] = useState(true);
  const [toolColors, setToolColors] = useState<Partial<Record<ToolId, RgbColor>>>({});
  const [lineWidth, setLineWidth] = useState(2);
  const offline = useOffline();
  const officeApps = useOfficeApps();
  // The browser converts every Office type on the conversion server, after asking.
  const openable = isTauri() ? officeApps : SERVER_OFFICE;

  const updates = useUpdates(
    // Read when it's asked, not when this was rendered: an update downloads for a while.
    () => ({
      unsaved: session.unsaved,
      adding: session.state.drafts.adding,
      busy: session.state.busy,
    }),
    (text) => session.say(text),
  );
  const picker = useFilePicker(
    acceptList(openable),
    busy,
    (file, job) => void openFile(session, { file, job }),
  );
  useStartupFile(
    (file) => void openFile(session, { file }),
    (err) => session.alert(`Could not open the file: ${messageOf(err)}`),
  );

  const app: AppShell = {
    theme,
    cycleTheme: () => setTheme(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length] as Theme),
    darkPages,
    setDarkPages,
    sidebar,
    toggleSidebar: () => setSidebar((shown) => !shown),
    toolColors,
    setToolColor: (tool, color) => setToolColors((all) => ({ ...all, [tool]: color })),
    lineWidth,
    setLineWidth,
    offline,
    officeOnThisPc: isTauri() && canConvertOffice(officeApps),
    dropHint: (picture) => dropHint(openable, picture),
    recovery,
    updates,
    chooseFile: picker.choose,
    open: (request) => openFile(session, request),
    restore: (record) => restoreRecovered(session, record),
  };

  return (
    <div className="app" data-recovery-checked={checked}>
      {/* What was shown of a document goes with it: the next one starts afresh. */}
      <DocumentWorkspace key={generation} app={app} session={session} />
      {picker.element}
      <Tips />
      <Footer>
        <UpdateSettings updates={updates} />
      </Footer>
    </div>
  );
}
