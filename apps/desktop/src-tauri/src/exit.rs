// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Ending the app on Linux.

/// Linux: from here on, `exit` ends the process straight away, with the same exit code, instead
/// of first running the libraries' cleanup code.
///
/// The app closes while other threads are still running, and some use what that cleanup frees.
/// One is tao's: it reads raw key events from the X server until the process is gone. libX11
/// frees its locks on exit, so a key pressed or let go just then (Alt+F4) crashed that thread,
/// and with it the app (#99). Nothing of the app's own is left to clean up by now.
pub fn without_library_cleanup() {
    use std::ffi::{c_int, c_void};

    extern "C" {
        fn on_exit(function: extern "C" fn(c_int, *mut c_void), argument: *mut c_void) -> c_int;
        fn _exit(status: c_int) -> !;
    }
    extern "C" fn end(status: c_int, _: *mut c_void) {
        // SAFETY: ends the process; safe to call at any time.
        unsafe { _exit(status) }
    }
    // SAFETY: `end` matches glibc's signature and doesn't use its argument. The function
    // registered last is called first, so nothing registered earlier runs. If it can't be
    // registered, the app exits as it would have without it.
    unsafe {
        on_exit(end, std::ptr::null_mut());
    }
}
