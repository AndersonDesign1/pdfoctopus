// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What can go wrong with a conversion, and what the user and the web app are told.

use std::time::Duration;

use serde::ser::SerializeStruct;
use serde::Serialize;

use super::{OfficeApp, MAX_INPUT_BYTES, TIME_LIMIT};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OfficeError {
    /// Not Windows.
    NotSupported,
    /// Not a file Office converts, or the request didn't hold one.
    UnknownType,
    TooLarge,
    /// Another conversion is running.
    Busy,
    NotInstalled(OfficeApp),
    /// The user has the app open (PowerPoint runs only once, so its automation would be the
    /// user's own window). Left alone rather than changed under them.
    InUse(OfficeApp),
    PasswordProtected(OfficeApp),
    Corrupt(OfficeApp),
    Timeout(OfficeApp),
    Cancelled,
    /// Anything else Office reported, with its own words.
    Failed(OfficeApp, String),
    /// Something on our side (a temporary file couldn't be written, say).
    Internal(String),
}

impl OfficeError {
    /// What the web app checks for (apps/web/src/office/convert.ts).
    pub fn code(&self) -> &'static str {
        match self {
            OfficeError::NotSupported => "not-supported",
            OfficeError::UnknownType => "unknown-type",
            OfficeError::TooLarge => "too-large",
            OfficeError::Busy => "busy",
            OfficeError::NotInstalled(_) => "not-installed",
            OfficeError::InUse(_) => "in-use",
            OfficeError::PasswordProtected(_) => "password",
            OfficeError::Corrupt(_) => "corrupt",
            OfficeError::Timeout(_) => "timeout",
            OfficeError::Cancelled => "cancelled",
            OfficeError::Failed(..) | OfficeError::Internal(_) => "failed",
        }
    }

    fn app(&self) -> Option<OfficeApp> {
        match self {
            OfficeError::NotInstalled(app)
            | OfficeError::InUse(app)
            | OfficeError::PasswordProtected(app)
            | OfficeError::Corrupt(app)
            | OfficeError::Timeout(app)
            | OfficeError::Failed(app, _) => Some(*app),
            _ => None,
        }
    }

    /// What the user is told.
    pub fn message(&self) -> String {
        match self {
            OfficeError::NotSupported => {
                "Converting Word, Excel and PowerPoint files isn't available on this \
                platform yet. It works in the PDFoctopus desktop app on Windows with Microsoft \
                Office installed, and in the web app."
                    .to_string()
            }
            OfficeError::UnknownType => {
                "PDFoctopus can only convert Word, Excel and PowerPoint files.".to_string()
            }
            OfficeError::TooLarge => format!(
                "This file is too big to convert here (the limit is {} MB).",
                MAX_INPUT_BYTES / (1024 * 1024)
            ),
            OfficeError::Busy => "Another file is being converted, or Office is still stopping \
                after one. Wait for it to finish, or cancel it, then try again. If this keeps \
                happening, restart PDFoctopus."
                .to_string(),
            OfficeError::NotInstalled(app) => format!(
                "{} isn't installed on this PC, so PDFoctopus can't convert this {}. Open it in \
                 a program that can read it, and save or print it as a PDF there.",
                app.name(),
                app.kind()
            ),
            OfficeError::InUse(app) => format!(
                "{0} is open on this PC. Save your work and close {0}, then try again.",
                app.name()
            ),
            OfficeError::PasswordProtected(app) => format!(
                "This {} is protected with a password, so it can't be converted. Open it in {}, \
                 save a copy without the password, and convert that copy.",
                app.kind(),
                app.name()
            ),
            OfficeError::Corrupt(app) => format!(
                "{} couldn't open this file. It may be damaged, or not really a {}.",
                app.name(),
                app.kind()
            ),
            OfficeError::Timeout(app) => format!(
                "{} took longer than {}, so the conversion was stopped. Try again, or open the \
                 file in {} and save it as a PDF there.",
                app.name(),
                duration_text(TIME_LIMIT),
                app.name()
            ),
            OfficeError::Cancelled => "The conversion was cancelled.".to_string(),
            OfficeError::Failed(app, detail) => {
                format!(
                    "{} couldn't convert this file. {}",
                    app.name(),
                    sentence(detail)
                )
            }
            OfficeError::Internal(detail) => {
                format!("The file couldn't be converted. {}", sentence(detail))
            }
        }
    }
}

/// "5 minutes", "1 minute", "30 seconds".
fn duration_text(duration: Duration) -> String {
    let seconds = duration.as_secs();
    let (count, unit) = if seconds >= 60 && seconds.is_multiple_of(60) {
        (seconds / 60, "minute")
    } else {
        (seconds, "second")
    };
    format!("{count} {unit}{}", if count == 1 { "" } else { "s" })
}

/// `text`, trimmed and ending with a full stop.
pub(super) fn sentence(text: &str) -> String {
    let text = text.trim();
    if text.ends_with(['.', '!', '?']) {
        text.to_string()
    } else {
        format!("{text}.")
    }
}

impl std::fmt::Display for OfficeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

/// Sent to the web app as `{ code, message, app }`.
impl Serialize for OfficeError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut error = serializer.serialize_struct("OfficeError", 3)?;
        error.serialize_field("code", self.code())?;
        error.serialize_field("message", &self.message())?;
        error.serialize_field("app", &self.app())?;
        error.end()
    }
}

#[cfg(test)]
mod tests;
