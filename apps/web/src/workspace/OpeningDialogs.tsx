// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What opening a file may ask or show: its password, whether an Office file may be sent to be
// converted, and that it's being converted.

import { ConsentDialog } from "../convertServer/ConsentDialog";
import { ConvertingDialog } from "../office/ConvertingDialog";
import type { DocumentSession, PasswordPrompt } from "../session/documentSession";
import { PasswordDialog } from "../ui/PasswordDialog";
import type { Workspace } from "./useWorkspace";

/** Try a password. Resolves to whether the dialog is done with. */
async function unlock(
  session: DocumentSession,
  prompt: PasswordPrompt,
  password: string,
): Promise<boolean> {
  try {
    const info = await session.engine().authenticate(password);
    if (info) {
      prompt.resolve(info);
    }
    return info !== null;
  } catch (err) {
    session.reportError("unlock this file", err);
    prompt.resolve("failed");
    return true;
  }
}

export function OpeningDialogs({ ws }: { ws: Workspace }) {
  const { session } = ws;
  const { converting, consent, passwordPrompt } = ws.view.state;
  return (
    <>
      {converting && (
        <ConvertingDialog
          fileName={converting.fileName}
          app={converting.app}
          server={converting.server}
          onCancel={() => session.conversion?.cancel()}
        />
      )}
      {consent && (
        <ConsentDialog
          request={consent.request}
          onAccept={() => consent.resolve(true)}
          onCancel={() => consent.resolve(false)}
        />
      )}
      {passwordPrompt && (
        <PasswordDialog
          fileName={passwordPrompt.fileName}
          onSubmit={(password) => unlock(session, passwordPrompt, password)}
          onCancel={() => passwordPrompt.resolve(null)}
        />
      )}
    </>
  );
}
