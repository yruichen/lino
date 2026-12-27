use lino_protocol::{UpdateArchive, UpdateFailure, UpdateRelease};
use lino_runtime::{updates, DocumentRuntime};
use std::sync::atomic::AtomicBool;

#[test]
fn public_releases_are_compared_safely_and_preferences_survive_reopening() {
    let data = r#"[{"tag_name":"v0.0.10","prerelease":true,"draft":false,"html_url":"https://untrusted.invalid/"},{"tag_name":"v0.0.9","prerelease":false,"draft":false}]"#;
    let beta = updates::evaluate(data, "0.0.9", true).unwrap();
    assert!(beta.newer);
    let release = beta.release.unwrap();
    assert_eq!(
        release.url,
        "https://github.com/yruichen/lino/releases/tag/v0.0.10"
    );
    assert!(release.archive.is_none(), "no asset, nothing to install");
    assert!(!updates::evaluate(data, "0.0.9", false).unwrap().newer);
    assert_eq!(
        updates::evaluate("not json", "0.0.9", true).unwrap_err(),
        UpdateFailure::InvalidResponse
    );
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("settings.json");
    let runtime = DocumentRuntime::default();
    let initial = runtime.configure_preferences(&path, None, None).unwrap();
    let mut old = serde_json::to_value(initial).unwrap();
    for key in ["automatic_update_checks", "include_prerelease_updates"] {
        old["values"].as_object_mut().unwrap().remove(key);
    }
    std::fs::write(&path, serde_json::to_vec(&old).unwrap()).unwrap();
    let restored = DocumentRuntime::default();
    let initial = restored.configure_preferences(&path, None, None).unwrap();
    assert!(!initial.values.automatic_update_checks);
    assert!(initial.values.include_prerelease_updates);
    let mut values = initial.values;
    values.automatic_update_checks = true;
    values.include_prerelease_updates = false;
    restored
        .update_preferences(&initial.revision, values)
        .unwrap();
    let reopened = DocumentRuntime::default()
        .configure_preferences(&path, None, None)
        .unwrap();
    assert!(reopened.values.automatic_update_checks);
    assert!(!reopened.values.include_prerelease_updates);
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[test]
fn only_the_platforms_archive_with_a_digest_is_offered_for_installing() {
    let digest = "a".repeat(64);
    let data = format!(
        r#"[{{"tag_name":"v0.6.0","prerelease":false,"draft":false,"assets":[
            {{"name":"Lino-v0.6.0-macos-arm64.dmg","browser_download_url":"https://github.com/yruichen/lino/releases/download/v0.6.0/Lino-v0.6.0-macos-arm64.dmg","digest":"sha256:{digest}"}},
            {{"name":"Lino-v0.6.0-macos-arm64.zip","browser_download_url":"https://github.com/yruichen/lino/releases/download/v0.6.0/Lino-v0.6.0-macos-arm64.zip","digest":"sha256:{digest}"}}]}}]"#
    );
    let archive = updates::evaluate(&data, "0.5.0", false)
        .unwrap()
        .release
        .unwrap()
        .archive
        .unwrap();
    assert!(archive.url.ends_with("/Lino-v0.6.0-macos-arm64.zip"));
    assert_eq!(archive.sha256, digest);
    let moved = data.replace("github.com/yruichen", "example.com/someone");
    assert!(updates::evaluate(&moved, "0.5.0", false)
        .unwrap()
        .release
        .unwrap()
        .archive
        .is_none());
}

#[test]
fn a_staged_update_is_kept_only_while_newer_and_on_the_channel() {
    let folder = tempfile::tempdir().unwrap();
    let staging = folder.path().join("Updates");
    std::fs::create_dir_all(staging.join("app/Lino.app")).unwrap();
    let record = |version: &str, prerelease: bool| {
        std::fs::write(
            staging.join("staged.json"),
            format!(r#"{{"version":"{version}","prerelease":{prerelease},"url":"u"}}"#),
        )
        .unwrap();
    };
    record("v0.6.0", false);
    assert_eq!(
        updates::staged(&staging, "0.5.0", false).unwrap().version,
        "v0.6.0"
    );
    record("v0.6.0-beta.1", true);
    assert!(updates::staged(&staging, "0.5.0", true).is_some());
    assert!(updates::staged(&staging, "0.5.0", false).is_none());
    assert!(
        !staging.exists(),
        "a beta left after leaving Beta is removed"
    );
    std::fs::create_dir_all(staging.join("app/Lino.app")).unwrap();
    record("v0.5.0", false);
    assert!(
        updates::staged(&staging, "0.5.0", false).is_none(),
        "once installed, the copy is removed"
    );
    assert!(!staging.exists());
}

#[test]
fn staging_refuses_a_release_that_is_not_newer_or_has_no_archive() {
    let folder = tempfile::tempdir().unwrap();
    let mut release = UpdateRelease {
        version: "v0.5.0".into(),
        url: String::new(),
        prerelease: false,
        archive: Some(UpdateArchive {
            url: "https://github.com/yruichen/lino/releases/download/v0.5.0/x.zip".into(),
            sha256: "0".repeat(64),
        }),
    };
    let stage = |release: &UpdateRelease| {
        updates::stage(
            release,
            "0.5.0",
            folder.path(),
            &mut |_, _| {},
            &AtomicBool::new(false),
        )
    };
    assert!(stage(&release).is_err());
    release.version = "v0.6.0".into();
    release.archive = None;
    assert!(stage(&release).is_err());
}

#[test]
fn automatic_checks_are_due_once_a_day_per_channel_and_remembered() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("updates.json");
    let mut schedule = updates::Schedule::open(&path);
    assert!(schedule.due(false, 1_000_000));
    schedule.attempted(false, 1_000_000);
    schedule.succeeded(false, 1_000_000);
    let reopened = updates::Schedule::open(&path);
    assert!(!reopened.due(false, 1_000_000 + 60));
    assert!(
        reopened.due(true, 1_000_000 + 60),
        "Beta keeps its own time"
    );
    assert!(reopened.due(false, 1_000_000 + 24 * 60 * 60));
    assert_eq!(reopened.last_success(false), Some(1_000_000));
    std::fs::write(&path, b"{\"schema_version\": 99}").unwrap();
    let mut unknown = updates::Schedule::open(&path);
    unknown.attempted(false, 5);
    assert_eq!(
        std::fs::read(&path).unwrap(),
        b"{\"schema_version\": 99}",
        "a newer record is left as it is"
    );
}

/// Downloads the newest published release and installs it over a stand-in app. Goes
/// online, so it runs only when asked: `cargo test -p lino-runtime --test updates -- --ignored`.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[test]
#[ignore]
fn the_published_release_downloads_verifies_and_installs() {
    let check = updates::check("0.0.1", false).expect("the feed is readable");
    assert!(check.newer);
    let release = check.release.unwrap();
    let folder = tempfile::tempdir().unwrap();
    let staging = folder.path().join("Updates");
    let mut reports = 0;
    let staged = updates::stage(
        &release,
        "0.0.1",
        &staging,
        &mut |_, _| reports += 1,
        &AtomicBool::new(false),
    )
    .expect("the release stages");
    assert!(reports > 1);
    let restored = updates::staged(&staging, "0.0.1", false).expect("staged survives");
    let app = folder.path().join("Applications/Lino.app");
    std::fs::create_dir_all(app.join("Contents")).unwrap();
    std::fs::write(app.join("Contents/old"), "old").unwrap();
    updates::install(&restored, &app).expect("installs");
    assert!(!app.join("Contents/old").exists());
    assert!(app.join("Contents/MacOS/lino-desktop").is_file());
    assert!(!staging.exists());
    drop(staged);
}
