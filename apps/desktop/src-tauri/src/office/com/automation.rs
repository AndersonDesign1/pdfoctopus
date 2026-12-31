// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Calling Office's objects by name (`IDispatch`), with the values and errors made safe to use
// from Rust: each is released or freed when dropped.

use std::mem::ManuallyDrop;
use std::path::Path;
use std::time::{Duration, Instant};

use windows::core::{BSTR, GUID, HSTRING, PCWSTR};
use windows::Win32::Foundation::{
    DISP_E_EXCEPTION, RPC_E_CALL_REJECTED, RPC_E_SERVERCALL_RETRYLATER, VARIANT_FALSE, VARIANT_TRUE,
};
use windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, IDispatch, COINIT, COINIT_APARTMENTTHREADED,
    COINIT_DISABLE_OLE1DDE, DISPATCH_FLAGS, DISPATCH_METHOD, DISPATCH_PROPERTYGET,
    DISPATCH_PROPERTYPUT, DISPPARAMS, EXCEPINFO,
};
use windows::Win32::System::Ole::DISPID_PROPERTYPUT;
use windows::Win32::System::Variant::{
    VariantClear, VARENUM, VARIANT, VARIANT_0_0_0, VT_BOOL, VT_BSTR, VT_DISPATCH, VT_I2, VT_I4,
    VT_I8, VT_INT, VT_UI4,
};

use super::super::{classify_failure, OfficeApp, OfficeError, Stage};

const LOCALE_USER_DEFAULT: u32 = 0x0400;

/// A failed COM call: its HRESULT (or the code in Office's exception) and Office's message.
pub(super) struct ComError {
    code: u32,
    description: String,
}

impl ComError {
    pub(super) fn from_windows(err: &windows::core::Error) -> Self {
        Self {
            code: err.code().0.cast_unsigned(),
            description: err.message(),
        }
    }

    pub(super) fn at(self, app: OfficeApp, stage: Stage) -> OfficeError {
        classify_failure(app, stage, self.code, &self.description)
    }
}

/// COM on this thread, as a single-threaded apartment (what Office expects), shut down when
/// dropped: after every object made on it has been released.
pub(super) struct Apartment;

impl Apartment {
    pub(super) fn enter() -> Result<Self, ComError> {
        let init = COINIT(COINIT_APARTMENTTHREADED.0 | COINIT_DISABLE_OLE1DDE.0);
        unsafe { CoInitializeEx(None, init) }
            .ok()
            .map_err(|err| ComError::from_windows(&err))?;
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

/// A VARIANT that is cleared (its string freed, its object released) when dropped.
#[repr(transparent)]
pub(super) struct Var(VARIANT);

impl Drop for Var {
    fn drop(&mut self) {
        unsafe {
            let _ = VariantClear(&raw mut self.0);
        }
    }
}

impl Var {
    fn empty() -> Self {
        Self(VARIANT::default())
    }

    fn with(vt: VARENUM, fill: impl FnOnce(&mut VARIANT_0_0_0)) -> Self {
        let mut value = VARIANT::default();
        unsafe {
            let inner = &mut *value.Anonymous.Anonymous;
            inner.vt = vt;
            fill(&mut inner.Anonymous);
        }
        Self(value)
    }

    pub(super) fn text(text: &str) -> Self {
        Self::with(VT_BSTR, |v| v.bstrVal = ManuallyDrop::new(BSTR::from(text)))
    }

    pub(super) fn path(path: &Path) -> Self {
        Self::text(&path.to_string_lossy())
    }

    pub(super) fn bool(value: bool) -> Self {
        Self::with(VT_BOOL, |v| {
            v.boolVal = if value { VARIANT_TRUE } else { VARIANT_FALSE }
        })
    }

    pub(super) fn int(value: i32) -> Self {
        Self::with(VT_I4, |v| v.lVal = value)
    }

    fn vt(&self) -> VARENUM {
        unsafe { self.0.Anonymous.Anonymous.vt }
    }

    fn object(&self) -> Option<IDispatch> {
        if self.vt() != VT_DISPATCH {
            return None;
        }
        unsafe { (*self.0.Anonymous.Anonymous.Anonymous.pdispVal).clone() }
    }

    fn number(&self) -> Option<i64> {
        let vt = self.vt();
        unsafe {
            let v = &self.0.Anonymous.Anonymous.Anonymous;
            match vt {
                VT_I4 => Some(i64::from(v.lVal)),
                VT_I2 => Some(i64::from(v.iVal)),
                VT_BOOL => Some(i64::from(v.boolVal.0)),
                VT_INT => Some(i64::from(v.intVal)),
                VT_UI4 => Some(i64::from(v.ulVal)),
                VT_I8 => Some(v.llVal),
                _ => None,
            }
        }
    }
}

/// An Office object, called by name. A call Office turns away because it's busy is tried
/// again until `deadline`.
pub(super) struct Object {
    pub(super) dispatch: IDispatch,
    pub(super) deadline: Instant,
}

impl Object {
    fn ids(&self, member: &str, arguments: &[&str]) -> Result<Vec<i32>, ComError> {
        let names: Vec<HSTRING> = std::iter::once(member)
            .chain(arguments.iter().copied())
            .map(HSTRING::from)
            .collect();
        let pointers: Vec<PCWSTR> = names.iter().map(|name| PCWSTR(name.as_ptr())).collect();
        let mut ids = vec![0i32; pointers.len()];
        unsafe {
            self.dispatch.GetIDsOfNames(
                &GUID::zeroed(),
                pointers.as_ptr(),
                pointers.len() as u32,
                LOCALE_USER_DEFAULT,
                ids.as_mut_ptr(),
            )
        }
        .map_err(|err| ComError {
            code: err.code().0.cast_unsigned(),
            description: format!("{member}: {}", err.message()),
        })?;
        Ok(ids)
    }

    fn invoke(
        &self,
        id: i32,
        flags: DISPATCH_FLAGS,
        mut values: Vec<Var>,
        mut ids: Vec<i32>,
    ) -> Result<Var, ComError> {
        // Every argument is named, so the order of `values` is the order of `ids`.
        let params = DISPPARAMS {
            rgvarg: values.as_mut_ptr().cast::<VARIANT>(),
            rgdispidNamedArgs: ids.as_mut_ptr(),
            cArgs: values.len() as u32,
            cNamedArgs: ids.len() as u32,
        };
        loop {
            let mut result = Var::empty();
            let mut exception = EXCEPINFO::default();
            let outcome = unsafe {
                self.dispatch.Invoke(
                    id,
                    &GUID::zeroed(),
                    LOCALE_USER_DEFAULT,
                    flags,
                    &raw const params,
                    Some(&raw mut result.0),
                    Some(&raw mut exception),
                    None,
                )
            };
            let error = take_exception(&mut exception);
            let err = match outcome {
                Ok(()) => return Ok(result),
                Err(err) => err,
            };
            let error = match error {
                Some(error) if err.code() == DISP_E_EXCEPTION => error,
                _ => ComError::from_windows(&err),
            };
            let busy = error.code == RPC_E_CALL_REJECTED.0.cast_unsigned()
                || error.code == RPC_E_SERVERCALL_RETRYLATER.0.cast_unsigned();
            if busy && Instant::now() < self.deadline {
                std::thread::sleep(Duration::from_millis(250));
                continue;
            }
            return Err(error);
        }
    }

    /// Calls a method with named arguments.
    pub(super) fn call(&self, method: &str, arguments: Vec<(&str, Var)>) -> Result<Var, ComError> {
        let names: Vec<&str> = arguments.iter().map(|(name, _)| *name).collect();
        let ids = self.ids(method, &names)?;
        let values = arguments.into_iter().map(|(_, value)| value).collect();
        self.invoke(ids[0], DISPATCH_METHOD, values, ids[1..].to_vec())
    }

    pub(super) fn get(&self, property: &str) -> Result<Var, ComError> {
        let ids = self.ids(property, &[])?;
        let flags = DISPATCH_FLAGS(DISPATCH_PROPERTYGET.0 | DISPATCH_METHOD.0);
        self.invoke(ids[0], flags, Vec::new(), Vec::new())
    }

    pub(super) fn put(&self, property: &str, value: Var) -> Result<(), ComError> {
        let ids = self.ids(property, &[])?;
        self.invoke(
            ids[0],
            DISPATCH_PROPERTYPUT,
            vec![value],
            vec![DISPID_PROPERTYPUT],
        )?;
        Ok(())
    }

    pub(super) fn object(&self, value: Var, what: &str) -> Result<Object, ComError> {
        let dispatch = value.object().ok_or_else(|| ComError {
            code: 0x8000_4005,
            description: format!("{what} gave no object"),
        })?;
        Ok(Object {
            dispatch,
            deadline: self.deadline,
        })
    }

    pub(super) fn get_object(&self, property: &str) -> Result<Object, ComError> {
        let value = self.get(property)?;
        self.object(value, property)
    }

    pub(super) fn number(&self, property: &str) -> Result<i64, ComError> {
        self.get(property)?.number().ok_or_else(|| ComError {
            code: 0x8000_4005,
            description: format!("{property} isn't a number"),
        })
    }
}

/// Office's exception, if it filled one in, with its strings freed.
fn take_exception(exception: &mut EXCEPINFO) -> Option<ComError> {
    if let Some(fill_in) = exception.pfnDeferredFillIn {
        let _ = unsafe { fill_in(exception) };
    }
    let description = String::from_utf16_lossy(&exception.bstrDescription);
    let code = if exception.scode != 0 {
        exception.scode.cast_unsigned()
    } else if exception.wCode != 0 {
        0x800A_0000 | u32::from(exception.wCode)
    } else {
        0
    };
    unsafe {
        ManuallyDrop::drop(&mut exception.bstrSource);
        ManuallyDrop::drop(&mut exception.bstrDescription);
        ManuallyDrop::drop(&mut exception.bstrHelpFile);
    }
    (code != 0 || !description.is_empty()).then_some(ComError { code, description })
}
