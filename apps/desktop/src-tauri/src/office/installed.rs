// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which Office apps are installed on this PC.

use std::path::PathBuf;

use serde::Serialize;

use super::{platform, OfficeApp};

/// Which Office apps can convert on this PC, for the web app to offer only those.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "one answer for each app, in the shape the web app reads"
)]
pub struct Availability {
    pub supported: bool,
    pub word: bool,
    pub excel: bool,
    pub powerpoint: bool,
}

pub fn availability() -> Availability {
    let installed = |app| installed_with(app, platform::read_class_value);
    Availability {
        supported: platform::SUPPORTED,
        word: installed(OfficeApp::Word),
        excel: installed(OfficeApp::Excel),
        powerpoint: installed(OfficeApp::PowerPoint),
    }
}

/// Whether `app` is installed, from the registry (without starting it): its `ProgID` names a
/// class whose `LocalServer32`, the program COM starts, is a file that exists. `read` returns
/// the default value of a key under `HKEY_CLASSES_ROOT`. A left-over registration from an
/// uninstalled Office points at a program that's gone.
pub fn installed_with(app: OfficeApp, read: impl Fn(&str) -> Option<String>) -> bool {
    let Some(clsid) = read(&format!("{}\\CLSID", app.prog_id())) else {
        return false;
    };
    let clsid = clsid.trim();
    let well_formed = clsid.len() == 38
        && clsid.starts_with('{')
        && clsid.ends_with('}')
        && clsid[1..37]
            .chars()
            .all(|c| c.is_ascii_hexdigit() || c == '-');
    if !well_formed {
        return false;
    }
    read(&format!("CLSID\\{clsid}\\LocalServer32"))
        .and_then(|command| server_exe(&command))
        .is_some_and(|exe| exe.is_file())
}

/// The program in a `LocalServer32` command line: quoted, or (as Office writes it) unquoted
/// with spaces in the path and arguments after the ".exe".
pub fn server_exe(command: &str) -> Option<PathBuf> {
    let command = command.trim();
    if let Some(rest) = command.strip_prefix('"') {
        let end = rest.find('"')?;
        return Some(PathBuf::from(&rest[..end]));
    }
    let end = command.to_ascii_lowercase().find(".exe")? + 4;
    Some(PathBuf::from(&command[..end]))
}

#[cfg(test)]
mod tests;
