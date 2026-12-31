// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What an error from Office itself means for the user.

use super::{OfficeApp, OfficeError};

/// Where in a conversion a COM call failed, which says what an unknown error most likely is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// Starting Office and setting it up.
    Start,
    /// Opening the file.
    Open,
    /// Writing the PDF, closing, quitting.
    Export,
}

// HRESULTs, as u32 so they can be matched on every platform.
const REGDB_E_CLASSNOTREG: u32 = 0x8004_0154;
const CO_E_CLASSSTRING: u32 = 0x8004_01F3;
const CO_E_APPNOTFOUND: u32 = 0x8004_01F5;
const CO_E_SERVER_EXEC_FAILURE: u32 = 0x8008_0005;
const RPC_E_SERVERFAULT: u32 = 0x8001_0105;
const RPC_E_DISCONNECTED: u32 = 0x8001_0108;
const RPC_S_SERVER_UNAVAILABLE: u32 = 0x8007_06BA;
const RPC_S_CALL_FAILED: u32 = 0x8007_06BE;
const RPC_S_CALL_FAILED_DNE: u32 = 0x8007_06BF;
/// Word's own errors come as 0x800A0000 plus the error number: 5408, "The password is
/// incorrect", and 5792, "The file appears to be corrupted".
const WORD_BAD_PASSWORD: u32 = 0x800A_0000 + 5408;
const WORD_CORRUPT: u32 = 0x800A_0000 + 5792;

/// Words in Office's (English) error messages that say a password stopped it. Office in other
/// languages is caught by the error numbers, by checking the file first (`inspect_input`),
/// and by an unknown error while opening being reported as a damaged file.
const PASSWORD_WORDS: &[&str] = &["password", "encrypted"];
const CORRUPT_WORDS: &[&str] = &[
    "corrupt",
    "damaged",
    "unreadable",
    "not valid",
    "recognizable format",
    "can't read",
    "cannot read",
    "trying to open",
];

/// What a failed COM call means for the user: `code` is its HRESULT (or the code in Office's
/// exception), `description` Office's own message.
pub fn classify_failure(app: OfficeApp, stage: Stage, code: u32, description: &str) -> OfficeError {
    match code {
        REGDB_E_CLASSNOTREG | CO_E_CLASSSTRING | CO_E_APPNOTFOUND => {
            return OfficeError::NotInstalled(app)
        }
        CO_E_SERVER_EXEC_FAILURE => {
            return OfficeError::Failed(app, format!("{} could not be started.", app.name()))
        }
        RPC_E_SERVERFAULT
        | RPC_E_DISCONNECTED
        | RPC_S_SERVER_UNAVAILABLE
        | RPC_S_CALL_FAILED
        | RPC_S_CALL_FAILED_DNE => {
            return OfficeError::Failed(app, format!("{} stopped unexpectedly.", app.name()))
        }
        WORD_BAD_PASSWORD if app == OfficeApp::Word => return OfficeError::PasswordProtected(app),
        WORD_CORRUPT if app == OfficeApp::Word => return OfficeError::Corrupt(app),
        _ => {}
    }
    let text = description.to_lowercase();
    if stage == Stage::Open && PASSWORD_WORDS.iter().any(|word| text.contains(word)) {
        return OfficeError::PasswordProtected(app);
    }
    if stage == Stage::Open || CORRUPT_WORDS.iter().any(|word| text.contains(word)) {
        return OfficeError::Corrupt(app);
    }
    let detail = description.trim();
    if detail.is_empty() {
        OfficeError::Failed(app, format!("Error 0x{code:08X}"))
    } else {
        OfficeError::Failed(app, detail.to_string())
    }
}

#[cfg(test)]
mod tests;
