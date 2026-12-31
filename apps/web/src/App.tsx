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
import { RecentFiles } from "./recent/recentFiles";
import { holdTabLock } from "./recovery/recoveryTab";
import { AutosaveSetting } from "./session/autosave";
import { DocumentTabs } from "./session/documentTabs";
import { messageOf } from "./session/messages";
import { useObserved } from "./session/observable";
import type { OpenRequest } from "./session/opening";
import { RecoveryOffers } from "./session/recoveryOffers";
import type { AppShell } from "./shell/appShell";
import { TabPanel } from "./shell/TabPanel";
import { TabStrip } from "./shell/TabStrip";
import { UpdateSettings } from "./shell/UpdateNotice";
import { useFilePicker } from "./shell/useFilePicker";
import { useOffline } from "./shell/useOffline";
import { useOpenedFiles } from "./shell/useOpenedFiles";
import { useUpdates } from "./shell/useUpdates";
import { useDarkPages } from "./ui/darkPages";
import { Tips } from "./ui/Tips";
import type { Theme } from "./ui/theme";
import { THEMES, useTheme } from "./ui/theme";
import { Welcome } from "./welcome/welcome";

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
  const [autosave] = useState(() => new AutosaveSetting());
  const [welcome] = useState(() => new Welcome());
  const [tabs] = useState(() => new DocumentTabs(recovery, new RecentFiles(), autosave));
  const { checked } = useObserved(recovery);
  const { tabs: sessions, active, unsaved } = useObserved(tabs);

  useEffect(() => {
    holdTabLock();
    void recovery.refresh();
    void tabs.recent.refresh();
    tabs.active.start();
  }, [recovery, tabs]);

  useEffect(() => {
    if (!unsaved) {
      return;
    }
    return warnBeforeClosing(() =>
      tabs.active.alert(
        "PDFoctopus stayed open because you have unsaved changes. Save them, then close it.",
      ),
    );
  }, [unsaved, tabs]);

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
    () => tabs.work,
    (text) => tabs.active.say(text),
  );
  const openAll = (requests: OpenRequest[]) => void tabs.openAll(requests);
  const notOpened = (err: unknown) =>
    tabs.active.alert(`Could not open the file: ${messageOf(err)}`);
  const picker = useFilePicker(acceptList(openable), tabs.recent, openAll, notOpened);
  useOpenedFiles(openAll, notOpened);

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
    autosave,
    updates,
    welcome,
    chooseFile: picker.choose,
    tabs,
  };

  return (
    <div className="app" data-recovery-checked={checked}>
      <TabStrip tabs={tabs} />
      {sessions.map((session) => (
        <TabPanel
          key={session.id}
          app={app}
          session={session}
          front={session === active}
          alone={sessions.length === 1}
        />
      ))}
      {picker.element}
      <Tips />
      <Footer>
        <button type="button" className="link-button" onClick={() => welcome.showNews()}>
          What's new
        </button>
        <UpdateSettings updates={updates} />
      </Footer>
    </div>
  );
}
