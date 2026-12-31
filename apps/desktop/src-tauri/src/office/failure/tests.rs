// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

#[test]
fn office_failures_are_told_apart() {
    use OfficeApp::*;
    // Office isn't installed, or won't start.
    assert_eq!(
        classify_failure(Word, Stage::Start, REGDB_E_CLASSNOTREG, ""),
        OfficeError::NotInstalled(Word)
    );
    assert_eq!(
        classify_failure(
            Excel,
            Stage::Start,
            CO_E_CLASSSTRING,
            "Invalid class string"
        ),
        OfficeError::NotInstalled(Excel)
    );
    assert_eq!(
        classify_failure(Excel, Stage::Start, CO_E_SERVER_EXEC_FAILURE, ""),
        OfficeError::Failed(Excel, "Microsoft Excel could not be started.".into())
    );
    // Word's own error numbers, in any language.
    assert_eq!(
        classify_failure(
            Word,
            Stage::Open,
            WORD_BAD_PASSWORD,
            "Das Kennwort ist falsch."
        ),
        OfficeError::PasswordProtected(Word)
    );
    assert_eq!(
        classify_failure(Word, Stage::Open, WORD_CORRUPT, ""),
        OfficeError::Corrupt(Word)
    );
    // Excel says both with error 1004; its words tell them apart.
    let excel_1004 = 0x800A_03EC;
    assert_eq!(
        classify_failure(
            Excel,
            Stage::Open,
            excel_1004,
            "The password you supplied is not correct."
        ),
        OfficeError::PasswordProtected(Excel)
    );
    assert_eq!(
        classify_failure(
            Excel,
            Stage::Open,
            excel_1004,
            "Excel cannot open the file because the file format or file extension is not valid."
        ),
        OfficeError::Corrupt(Excel)
    );
    // Anything else while opening: most likely the file.
    assert_eq!(
        classify_failure(
            PowerPoint,
            Stage::Open,
            0x8004_8004,
            "Presentations.Open : Fehler"
        ),
        OfficeError::Corrupt(PowerPoint)
    );
    // Office crashed, or was ended.
    assert_eq!(
        classify_failure(PowerPoint, Stage::Open, RPC_S_SERVER_UNAVAILABLE, ""),
        OfficeError::Failed(
            PowerPoint,
            "Microsoft PowerPoint stopped unexpectedly.".into()
        )
    );
    // While exporting, Office's words are passed on.
    assert_eq!(
        classify_failure(Excel, Stage::Export, excel_1004, "Document not saved."),
        OfficeError::Failed(Excel, "Document not saved.".into())
    );
    assert_eq!(
        classify_failure(Word, Stage::Export, 0x8000_4005, " "),
        OfficeError::Failed(Word, "Error 0x80004005".into())
    );
    // "password" in an export error isn't a protected file.
    assert!(matches!(
        classify_failure(Word, Stage::Export, 0x8000_4005, "password"),
        OfficeError::Failed(..)
    ));
}
