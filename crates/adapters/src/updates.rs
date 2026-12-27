//! Updating Lino: reading the public release feed, downloading an archive and checking its
//! SHA-256 while it arrives, unpacking it and checking the app inside, and replacing the
//! installed app with it. Only the app's version is sent; no account, documents or paths.

use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

/// The release list the site publishes from GitHub Releases, without the GitHub API.
const FEED: &str = "https://yruichen.github.io/lino/updates/releases.json";
/// A release list is a few kilobytes; the site's generator refuses more than this.
const MAX_FEED_BYTES: u64 = 2 * 1024 * 1024;
/// A release archive is about ten megabytes; anything past this is not one.
const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateError {
    /// Offline, refused or too slow.
    Network,
    RateLimited,
    Http(u16),
    /// The answer was not what was asked for, or too large.
    InvalidResponse,
    /// The bytes did not match the published SHA-256.
    Corrupt,
    /// The unpacked app is not a validly signed Lino of the expected version.
    Unverified,
    /// Writing, unpacking or moving files failed.
    Disk,
    Cancelled,
    /// This platform has no in-app installer.
    Unsupported,
}

fn agent(version: &str, read_timeout: Duration, global: Option<Duration>) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_per_read(Some(read_timeout))
        .timeout_global(global)
        .user_agent(format!("Lino/{version}"))
        .build()
        .into()
}

fn request_error(error: ureq::Error) -> UpdateError {
    match error {
        ureq::Error::StatusCode(429) => UpdateError::RateLimited,
        ureq::Error::StatusCode(code) => UpdateError::Http(code),
        ureq::Error::BodyExceedsLimit(_) => UpdateError::InvalidResponse,
        _ => UpdateError::Network,
    }
}

/// The release list, as JSON text.
pub fn fetch_feed(version: &str) -> Result<String, UpdateError> {
    let mut response = agent(
        version,
        Duration::from_secs(15),
        Some(Duration::from_secs(30)),
    )
    .get(FEED)
    .header("Accept", "application/json")
    .call()
    .map_err(request_error)?;
    response
        .body_mut()
        .with_config()
        .limit(MAX_FEED_BYTES)
        .read_to_string()
        .map_err(|error| match error {
            ureq::Error::BodyExceedsLimit(_) => UpdateError::InvalidResponse,
            ureq::Error::Io(_) | ureq::Error::Timeout(_) => UpdateError::Network,
            _ => UpdateError::InvalidResponse,
        })
}

/// Downloads `url` to `destination`, which then holds exactly the bytes whose SHA-256 is
/// `sha256` (lowercase hex). `progress` hears how much has arrived, and of how much.
pub fn download(
    url: &str,
    sha256: &str,
    version: &str,
    destination: &Path,
    progress: &mut dyn FnMut(u64, Option<u64>),
    cancel: &AtomicBool,
) -> Result<(), UpdateError> {
    // Each read may wait half a minute; the whole download has no limit but the user's.
    let mut response = agent(version, Duration::from_secs(30), None)
        .get(url)
        .call()
        .map_err(request_error)?;
    let total = response.body().content_length();
    if total.is_some_and(|total| total > MAX_ARCHIVE_BYTES) {
        return Err(UpdateError::InvalidResponse);
    }
    let reader = response
        .body_mut()
        .with_config()
        .limit(MAX_ARCHIVE_BYTES)
        .reader();
    save_verified(reader, total, sha256, destination, progress, cancel)
}

/// Copies `reader` to `destination` through a temporary file beside it, hashing as it
/// goes. The destination appears only when every byte matched; otherwise nothing is left.
pub fn save_verified(
    mut reader: impl Read,
    total: Option<u64>,
    sha256: &str,
    destination: &Path,
    progress: &mut dyn FnMut(u64, Option<u64>),
    cancel: &AtomicBool,
) -> Result<(), UpdateError> {
    let parent = destination.parent().ok_or(UpdateError::Disk)?;
    fs::create_dir_all(parent).map_err(|_| UpdateError::Disk)?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|_| UpdateError::Disk)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    let mut received = 0u64;
    let mut reported = None;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(UpdateError::Cancelled);
        }
        let read = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(UpdateError::Network),
        };
        hasher.update(&buffer[..read]);
        file.write_all(&buffer[..read])
            .map_err(|_| UpdateError::Disk)?;
        received += read as u64;
        if received > MAX_ARCHIVE_BYTES {
            return Err(UpdateError::InvalidResponse);
        }
        // Each whole percent, or each megabyte when the size is unknown.
        let step = match total {
            Some(total) if total > 0 => received * 100 / total,
            _ => received >> 20,
        };
        if reported != Some(step) {
            reported = Some(step);
            progress(received, total);
        }
    }
    if total.is_some_and(|total| total != received) {
        return Err(UpdateError::Network);
    }
    if hex(&hasher.finalize()) != sha256 {
        return Err(UpdateError::Corrupt);
    }
    file.as_file().sync_all().map_err(|_| UpdateError::Disk)?;
    file.persist(destination).map_err(|_| UpdateError::Disk)?;
    Ok(())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Where the running app is, and whether it can replace itself there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Location {
    /// The app bundle, in a folder Lino can write.
    Bundle(PathBuf),
    /// macOS runs a downloaded app from a temporary read-only copy until it is moved.
    Translocated,
    /// The app or its folder cannot be written, such as an app on a disk image.
    ReadOnly,
    Unsupported,
}

/// Where the running app is installed.
pub fn location() -> Location {
    #[cfg(target_os = "macos")]
    {
        let Some(bundle) = std::env::current_exe()
            .and_then(|exe| exe.canonicalize())
            .ok()
            .and_then(|exe| exe.ancestors().nth(3).map(Path::to_path_buf))
            .filter(|bundle| {
                bundle
                    .extension()
                    .is_some_and(|extension| extension == "app")
            })
        else {
            return Location::Unsupported;
        };
        bundle_location(bundle)
    }
    #[cfg(not(target_os = "macos"))]
    Location::Unsupported
}

/// Whether `bundle` can be replaced where it is.
pub fn bundle_location(bundle: PathBuf) -> Location {
    if bundle
        .components()
        .any(|part| part.as_os_str() == "AppTranslocation")
    {
        return Location::Translocated;
    }
    let writable = |path: &Path| writable(path);
    match bundle.parent() {
        Some(parent) if writable(parent) && writable(&bundle) => Location::Bundle(bundle),
        _ => Location::ReadOnly,
    }
}

#[cfg(unix)]
fn writable(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `path` is a valid NUL-terminated string for the duration of the call.
    unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
}

#[cfg(not(unix))]
fn writable(_: &Path) -> bool {
    false
}

/// Unpacks `archive` into the empty folder `into` and gives the app inside, `Lino.app`.
pub fn unpack(archive: &Path, into: &Path) -> Result<PathBuf, UpdateError> {
    #[cfg(target_os = "macos")]
    {
        if into.exists() {
            fs::remove_dir_all(into).map_err(|_| UpdateError::Disk)?;
        }
        fs::create_dir_all(into).map_err(|_| UpdateError::Disk)?;
        // `ditto` keeps the bundle's signature, symbolic links and extended attributes.
        let unpacked = std::process::Command::new("/usr/bin/ditto")
            .args(["-x", "-k"])
            .arg(archive)
            .arg(into)
            .status()
            .map_err(|_| UpdateError::Disk)?;
        if !unpacked.success() {
            return Err(UpdateError::Disk);
        }
        let app = into.join("Lino.app");
        if !app.is_dir() || app.is_symlink() {
            return Err(UpdateError::Unverified);
        }
        Ok(app)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (archive, into);
        Err(UpdateError::Unsupported)
    }
}

/// The value of `key` in the app's Info.plist.
pub fn bundle_value(app: &Path, key: &str) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("/usr/bin/plutil")
            .args(["-extract", key, "raw", "-o", "-"])
            .arg(app.join("Contents/Info.plist"))
            .output()
            .ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, key);
        None
    }
}

/// Checks that `app` is an intact, signed app with `identifier` at `version`.
pub fn verify_app(app: &Path, identifier: &str, version: &str) -> Result<(), UpdateError> {
    #[cfg(target_os = "macos")]
    {
        let signed = std::process::Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(app)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map_err(|_| UpdateError::Unverified)?;
        let same = |key, expected: &str| bundle_value(app, key).as_deref() == Some(expected);
        if signed.success()
            && same("CFBundleIdentifier", identifier)
            && same("CFBundleShortVersionString", version)
        {
            Ok(())
        } else {
            Err(UpdateError::Unverified)
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, identifier, version);
        Err(UpdateError::Unsupported)
    }
}

/// Puts a copy of `incoming` where `target` is. The old app moves aside first and comes
/// back if the new one cannot take its place, so `target` is never left missing.
pub fn replace_app(incoming: &Path, target: &Path) -> Result<(), UpdateError> {
    let parent = target.parent().ok_or(UpdateError::Disk)?;
    let name = target
        .file_name()
        .ok_or(UpdateError::Disk)?
        .to_string_lossy()
        .into_owned();
    let pid = std::process::id();
    let copy = parent.join(format!(".{name}.incoming-{pid}"));
    let old = parent.join(format!(".{name}.outgoing-{pid}"));
    for leftover in [&copy, &old] {
        if leftover.exists() {
            fs::remove_dir_all(leftover).map_err(|_| UpdateError::Disk)?;
        }
    }
    // A copy beside the target, so the swap is two renames on one volume.
    copy_app(incoming, &copy).inspect_err(|_| {
        let _ = fs::remove_dir_all(&copy);
    })?;
    if fs::rename(target, &old).is_err() {
        let _ = fs::remove_dir_all(&copy);
        return Err(UpdateError::Disk);
    }
    if fs::rename(&copy, target).is_err() {
        let _ = fs::rename(&old, target);
        let _ = fs::remove_dir_all(&copy);
        return Err(UpdateError::Disk);
    }
    let _ = fs::remove_dir_all(&old);
    Ok(())
}

fn copy_app(from: &Path, to: &Path) -> Result<(), UpdateError> {
    #[cfg(target_os = "macos")]
    {
        let copied = std::process::Command::new("/usr/bin/ditto")
            .arg(from)
            .arg(to)
            .status()
            .map_err(|_| UpdateError::Disk)?;
        copied.success().then_some(()).ok_or(UpdateError::Disk)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (from, to);
        Err(UpdateError::Unsupported)
    }
}

/// Opens `app` once this process has exited, so the new app starts as its only copy.
pub fn relaunch_after_exit(app: &Path) {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("/bin/sh")
            .args([
                "-c",
                "while /bin/kill -0 \"$0\" 2>/dev/null; do /bin/sleep 0.2; done; exec /usr/bin/open \"$1\"",
            ])
            .arg(std::process::id().to_string())
            .arg(app)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    const HELLO_SHA256: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    fn save(bytes: &[u8], total: Option<u64>, sha256: &str, to: &Path) -> Result<(), UpdateError> {
        save_verified(
            bytes,
            total,
            sha256,
            to,
            &mut |_, _| {},
            &AtomicBool::new(false),
        )
    }

    #[test]
    fn a_download_appears_only_when_its_sha256_matches() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("Lino.zip");
        assert_eq!(
            save(b"hellO", Some(5), HELLO_SHA256, &file),
            Err(UpdateError::Corrupt)
        );
        assert!(!file.exists());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 0);
        save(b"hello", Some(5), HELLO_SHA256, &file).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"hello");
    }

    #[test]
    fn a_short_or_cancelled_download_leaves_nothing() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("Lino.zip");
        assert_eq!(
            save(b"hello", Some(9), HELLO_SHA256, &file),
            Err(UpdateError::Network)
        );
        let cancelled = save_verified(
            &b"hello"[..],
            None,
            HELLO_SHA256,
            &file,
            &mut |_, _| {},
            &AtomicBool::new(true),
        );
        assert_eq!(cancelled, Err(UpdateError::Cancelled));
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 0);
    }

    #[test]
    fn progress_is_reported_per_percent_not_per_read() {
        let folder = tempfile::tempdir().unwrap();
        let bytes = vec![7u8; 1 << 20];
        let sha = hex(&Sha256::digest(&bytes));
        let mut reports = Vec::new();
        save_verified(
            &bytes[..],
            Some(bytes.len() as u64),
            &sha,
            &folder.path().join("a.zip"),
            &mut |received, total| reports.push((received, total)),
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(reports.len() <= 101, "{} reports", reports.len());
        assert_eq!(reports.last(), Some(&(1 << 20, Some(1 << 20))));
    }

    #[test]
    fn replacing_an_app_keeps_the_old_one_when_the_new_one_cannot_be_copied() {
        let folder = tempfile::tempdir().unwrap();
        let target = folder.path().join("Lino.app");
        fs::create_dir_all(target.join("Contents")).unwrap();
        fs::write(target.join("Contents/old"), "old").unwrap();
        let missing = folder.path().join("missing/Lino.app");
        assert!(replace_app(&missing, &target).is_err());
        assert_eq!(
            fs::read_to_string(target.join("Contents/old")).unwrap(),
            "old"
        );
        let names: Vec<_> = fs::read_dir(folder.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, ["Lino.app"]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn replacing_an_app_swaps_the_whole_bundle() {
        let folder = tempfile::tempdir().unwrap();
        let target = folder.path().join("Lino.app");
        fs::create_dir_all(target.join("Contents")).unwrap();
        fs::write(target.join("Contents/old"), "old").unwrap();
        let incoming = folder.path().join("staged/Lino.app");
        fs::create_dir_all(incoming.join("Contents")).unwrap();
        fs::write(incoming.join("Contents/new"), "new").unwrap();
        replace_app(&incoming, &target).unwrap();
        assert!(!target.join("Contents/old").exists());
        assert_eq!(
            fs::read_to_string(target.join("Contents/new")).unwrap(),
            "new"
        );
        assert!(
            incoming.exists(),
            "the staged copy stays until it is discarded"
        );
        let mut names: Vec<_> = fs::read_dir(folder.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["Lino.app", "staged"]);
    }

    #[test]
    fn a_translocated_app_cannot_replace_itself() {
        let path = PathBuf::from("/private/var/folders/x/AppTranslocation/ABC/d/Lino.app");
        assert_eq!(bundle_location(path), Location::Translocated);
    }

    // Elsewhere nothing counts as writable: Lino replaces itself only on macOS.
    #[cfg(unix)]
    #[test]
    fn an_app_in_a_writable_folder_can_replace_itself() {
        let folder = tempfile::tempdir().unwrap();
        let app = folder.path().join("Lino.app");
        fs::create_dir_all(&app).unwrap();
        assert_eq!(bundle_location(app.clone()), Location::Bundle(app));
    }
}
