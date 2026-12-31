// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

#[test]
fn errors_have_a_code_and_a_message() {
    let errors = [
        (OfficeError::NotSupported, "not-supported"),
        (OfficeError::UnknownType, "unknown-type"),
        (OfficeError::TooLarge, "too-large"),
        (OfficeError::Busy, "busy"),
        (OfficeError::NotInstalled(OfficeApp::Excel), "not-installed"),
        (OfficeError::InUse(OfficeApp::PowerPoint), "in-use"),
        (OfficeError::PasswordProtected(OfficeApp::Word), "password"),
        (OfficeError::Corrupt(OfficeApp::Word), "corrupt"),
        (OfficeError::Timeout(OfficeApp::Word), "timeout"),
        (OfficeError::Cancelled, "cancelled"),
        (OfficeError::Failed(OfficeApp::Word, "x".into()), "failed"),
        (OfficeError::Internal("x".into()), "failed"),
    ];
    for (error, code) in errors {
        assert_eq!(error.code(), code);
        let message = error.message();
        assert!(message.ends_with('.'), "{message}");
    }
    assert!(OfficeError::NotInstalled(OfficeApp::Excel)
        .message()
        .starts_with("Microsoft Excel isn't installed"));
    assert!(OfficeError::Timeout(OfficeApp::Word)
        .message()
        .contains("5 minutes"));
    let json = serde_json::to_value(OfficeError::PasswordProtected(OfficeApp::PowerPoint)).unwrap();
    assert_eq!(json["code"], "password");
    assert_eq!(json["app"], "powerpoint");
    assert!(json["message"]
        .as_str()
        .unwrap()
        .contains("PowerPoint presentation is protected with a password"));
    assert_eq!(
        serde_json::to_value(OfficeError::Busy).unwrap()["app"],
        serde_json::Value::Null
    );
    assert_eq!(
        OfficeError::Failed(OfficeApp::Excel, "  Out of memory ".into()).message(),
        "Microsoft Excel couldn't convert this file. Out of memory."
    );
}

#[test]
fn durations_read_naturally() {
    assert_eq!(duration_text(Duration::from_secs(300)), "5 minutes");
    assert_eq!(duration_text(Duration::from_secs(60)), "1 minute");
    assert_eq!(duration_text(Duration::from_secs(30)), "30 seconds");
    assert_eq!(duration_text(Duration::from_secs(90)), "90 seconds");
    assert_eq!(duration_text(Duration::from_secs(1)), "1 second");
}
