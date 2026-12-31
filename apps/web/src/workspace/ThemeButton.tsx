// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AppShell } from "../shell/appShell";
import type { IconName } from "../ui/icons";
import { Icon } from "../ui/icons";
import type { Theme } from "../ui/theme";

const THEME_ICON: Record<Theme, IconName> = { system: "system", light: "sun", dark: "moon" };
export const THEME_LABEL: Record<Theme, string> = {
  system: "Auto theme",
  light: "Light theme",
  dark: "Dark theme",
};

export function ThemeButton({ app }: { app: AppShell }) {
  return (
    <button
      type="button"
      className="tool icon theme-toggle"
      onClick={app.cycleTheme}
      title="Switch between light, dark and your system's setting"
      aria-label={`Theme: ${THEME_LABEL[app.theme]}. Click to change.`}
    >
      <Icon name={THEME_ICON[app.theme]} />
    </button>
  );
}
