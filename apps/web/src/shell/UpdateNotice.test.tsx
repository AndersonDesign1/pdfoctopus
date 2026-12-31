// SPDX-License-Identifier: AGPL-3.0-or-later

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AvailableUpdate, UpdateState } from "../desktopUpdate";
import { UpdateNotice } from "./UpdateNotice";
import type { Updates } from "./useUpdates";

const update = { version: "0.2.0", currentVersion: "0.1.3", notes: "- Faster" } as AvailableUpdate;

function shown(desktop: UpdateState, quiet: boolean, ready = false): string {
  const updates = { ready, desktop } as Updates;
  return renderToStaticMarkup(<UpdateNotice updates={updates} quiet={quiet} />);
}

describe("where an update is offered", () => {
  it("is a pop-up on a quiet start screen, for what needs an answer", () => {
    for (const state of [{ kind: "ask" }, { kind: "available", update }] as UpdateState[]) {
      const html = shown(state, true);
      expect(html).toContain("<dialog");
      expect(html).not.toContain('class="pdfo-update"');
    }
    expect(shown({ kind: "idle" }, true, true)).toContain("Reload now");
    expect(shown({ kind: "available", update }, true)).toContain("Download and install");
  });

  it("is a card while someone works, or while there's nothing to answer", () => {
    expect(shown({ kind: "available", update }, false)).not.toContain("<dialog");
    expect(shown({ kind: "available", update }, false)).toContain('class="pdfo-update"');
    const downloading = shown({ kind: "downloading", version: "0.2.0", done: 1, total: 4 }, true);
    expect(downloading).not.toContain("<dialog");
    expect(downloading).toContain("<progress");
  });

  it("is only an empty live region when there's no update", () => {
    const html = shown({ kind: "idle" }, true);
    expect(html).not.toContain("<dialog");
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain("<button");
  });
});
