// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef, useState } from "react";
import { takeKeyboard } from "../windowFocus";
import { Modal } from "./Modal";

export function PasswordDialog({
  fileName,
  onSubmit,
  onCancel,
}: {
  fileName: string;
  /** Resolves to false if the password was wrong. */
  onSubmit(password: string): Promise<boolean>;
  onCancel(): void;
}) {
  const [password, setPassword] = useState("");
  const [wrong, setWrong] = useState(false);
  const [checking, setChecking] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // The field is disabled during the check, which drops focus; put it back after a wrong
  // password so the user can simply type again.
  useEffect(() => {
    if (wrong && !checking) {
      inputRef.current?.focus();
    }
  }, [wrong, checking]);
  // It often opens straight after the file picker, which can keep the keyboard (Windows).
  useEffect(() => {
    void takeKeyboard();
  }, []);
  return (
    <Modal title="Password required" onClose={onCancel}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setChecking(true);
          const ok = await onSubmit(password);
          setChecking(false);
          if (!ok) {
            setWrong(true);
            setPassword("");
          }
        }}
      >
        <p>
          <strong>{fileName}</strong> is protected. Enter its password to open it.
        </p>
        <label className="pdfo-field">
          Password
          <input
            ref={inputRef}
            type="password"
            // The file's password, not one for this site.
            autoComplete="off"
            value={password}
            disabled={checking}
            onChange={(e) => {
              setPassword(e.target.value);
              setWrong(false);
            }}
            aria-invalid={wrong}
            aria-describedby={wrong ? "pdfo-password-error" : undefined}
          />
        </label>
        {wrong && (
          <p id="pdfo-password-error" className="pdfo-error" role="alert">
            That password isn't right. Try again.
          </p>
        )}
        <div className="pdfo-dialog-actions">
          <button type="button" className="button secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="button" disabled={checking || password === ""}>
            Open
          </button>
        </div>
      </form>
    </Modal>
  );
}
