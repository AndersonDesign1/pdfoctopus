// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Passwords and permissions. They take effect when the file is saved, which then rewrites the
// whole file: an incremental save can't change how a file is encrypted.

import type { PasswordSpec, SecurityInfo } from "../security";
import {
  ALL_PERMISSIONS,
  checkPasswordSpec,
  filePermissions,
  filePrinting,
  fileRestricts,
} from "../security";
import type { EngineContext } from "./context";
import type { EditResult } from "./types";

/** The file's security, and what the next save will do to it. */
export function securityInfo(ctx: EngineContext): SecurityInfo {
  const doc = ctx.doc;
  const pdf = doc?.asPDF();
  const method = doc?.getMetaData("encryption");
  const encrypted = !!method && method !== "None";
  const permissions = pdf ? filePermissions(pdf) : { ...ALL_PERMISSIONS };
  const change = ctx.securityChange;
  return {
    encrypted,
    method: encrypted ? method : undefined,
    permissions,
    printing: pdf && encrypted && !ctx.ownerUnlocked ? filePrinting(pdf) : "full",
    canChange: !encrypted || ctx.ownerUnlocked || !(pdf && fileRestricts(pdf)),
    pending: change ? change.kind : "none",
    pendingOpenPassword: change?.kind === "protect" ? !!change.spec.openPassword : undefined,
    pendingPermissions: change?.kind === "protect" ? { ...change.spec.permissions } : undefined,
  };
}

/**
 * Protect the file with a password (to open it, to change its permissions, or both) when
 * it's next saved, as one undoable step.
 */
export function setPassword(ctx: EngineContext, spec: PasswordSpec): EditResult {
  ctx.requirePdf();
  if (!securityInfo(ctx).canChange) {
    throw new Error("Unlock the permissions with the permissions password first");
  }
  checkPasswordSpec(spec);
  const copy: PasswordSpec = {
    openPassword: spec.openPassword ?? "",
    permissionsPassword: spec.permissionsPassword ?? "",
    permissions: { ...spec.permissions },
  };
  return securityStep(ctx, copy.openPassword ? "Add password" : "Restrict permissions", {
    kind: "protect",
    spec: copy,
  });
}

/** Save the file without a password (and without restrictions), as one undoable step. */
export function removePassword(ctx: EngineContext): EditResult {
  ctx.requirePdf();
  const security = securityInfo(ctx);
  if (!security.canChange) {
    throw new Error("Unlock the permissions with the permissions password first");
  }
  if (!security.encrypted && security.pending !== "protect") {
    throw new Error("This file has no password");
  }
  return securityStep(ctx, "Remove password", security.encrypted ? { kind: "remove" } : null);
}

function securityStep(
  ctx: EngineContext,
  label: string,
  next: EngineContext["securityChange"],
): EditResult {
  const before = ctx.securityChange;
  let applied = true;
  ctx.securityChange = next;
  return ctx.run({
    label,
    redo: () => {
      if (applied) {
        return;
      }
      ctx.securityChange = next;
      applied = true;
    },
    undo: () => {
      ctx.securityChange = before;
      applied = false;
    },
  });
}

/** Refuse when the file doesn't allow copying its content, unless it was unlocked. */
export function requireCopyAllowed(ctx: EngineContext) {
  const security = securityInfo(ctx);
  if (security.encrypted && !security.permissions.copy && !ctx.ownerUnlocked) {
    throw new Error(
      "This file doesn't allow copying its content. To export it, unlock its permissions " +
        "with the permissions password first (Password).",
    );
  }
}
