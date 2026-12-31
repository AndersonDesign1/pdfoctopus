// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reading where Office is registered.

use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{
    RegGetValueW, HKEY_CLASSES_ROOT, REG_ROUTINE_FLAGS, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6432KEY,
    RRF_SUBKEY_WOW6464KEY,
};

/// The default value of a key under `HKEY_CLASSES_ROOT`, in the 64-bit registry or the 32-bit
/// one (32-bit Office on 64-bit Windows registers there, and COM still starts it).
pub fn read_class_value(subkey: &str) -> Option<String> {
    [RRF_SUBKEY_WOW6464KEY, RRF_SUBKEY_WOW6432KEY]
        .into_iter()
        .find_map(|view| read_string(subkey, REG_ROUTINE_FLAGS(RRF_RT_REG_SZ.0 | view.0)))
}

fn read_string(subkey: &str, flags: REG_ROUTINE_FLAGS) -> Option<String> {
    let key = HSTRING::from(subkey);
    let mut size = 0u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CLASSES_ROOT,
            &key,
            PCWSTR::null(),
            flags,
            None,
            None,
            Some(&raw mut size),
        )
    };
    if status != ERROR_SUCCESS || size == 0 {
        return None;
    }
    let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
    let status = unsafe {
        RegGetValueW(
            HKEY_CLASSES_ROOT,
            &key,
            PCWSTR::null(),
            flags,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&raw mut size),
        )
    };
    if status != ERROR_SUCCESS {
        return None;
    }
    let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..end]))
}
