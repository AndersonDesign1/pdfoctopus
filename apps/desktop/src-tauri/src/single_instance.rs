// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One running app: starting PDFoctopus again (double-clicking another PDF) hands the files to
// the app that's already running and brings its window to the front, instead of opening a second
// window. On Linux that goes over the session's D-Bus; where there is none, each start is an app
// of its own, as before.

use std::ffi::OsString;
use std::path::Path;

use tauri::plugin::{Plugin, TauriPlugin};
use tauri::{AppHandle, Emitter, Manager, Wry};

use crate::files::launch;
use crate::files::opened::OpenedFiles;

/// Tells the page that files are waiting (`take_opened_files`).
const FILES_OPENED: &str = "files-opened";

/// Must be the first plugin: a second start ends when it's set up, before anything else runs.
pub fn plugin() -> impl Plugin<Wry> {
    FromLaunchFolder(tauri_plugin_single_instance::init(started_again))
}

/// In the running app: the app was started again with `args` (the program first) in the folder
/// `cwd`. Doesn't wait for anything, as on Windows this runs on the main thread. If the page
/// isn't ready yet, the files wait for it.
fn started_again(app: &AppHandle, args: Vec<String>, cwd: String) {
    let args = args.into_iter().skip(1).map(OsString::from);
    let paths = launch::paths_in(args, Path::new(&cwd));
    if !paths.is_empty() {
        app.state::<OpenedFiles>().queue(paths);
        if let Err(err) = app.emit(FILES_OPENED, ()) {
            eprintln!("The page couldn't be told about new files: {err}");
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        // Each does what it can: a window manager may refuse to bring a window to the front.
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// The single-instance plugin, set up in the folder the app was started in. It sends the
/// current folder along with the command line, and an AppImage's start script has changed that
/// (`launch_folder`), so it's changed back for just as long. If the running app can't be
/// reached, this one starts normally instead of failing.
struct FromLaunchFolder(TauriPlugin<Wry>);

impl Plugin<Wry> for FromLaunchFolder {
    fn name(&self) -> &'static str {
        self.0.name()
    }

    fn initialize(
        &mut self,
        app: &AppHandle,
        config: serde_json::Value,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let current = std::env::current_dir();
        let changed = std::env::set_current_dir(launch::this_launch_folder()).is_ok();
        let result = self.0.initialize(app, config);
        if let (true, Ok(folder)) = (changed, current) {
            std::env::set_current_dir(folder)?;
        }
        if let Err(err) = result {
            eprintln!("The running app couldn't be reached, so this one starts too: {err}");
        }
        Ok(())
    }
}
