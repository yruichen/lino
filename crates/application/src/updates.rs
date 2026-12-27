//! Release selection, the trust rule for a release's archive and the daily check interval
//! are shared; HTTP, unpacking, installing and presentation are ports.
use semver::Version;

/// The public repository whose releases Lino installs from.
pub const REPOSITORY: &str = "https://github.com/yruichen/lino";
/// Automatic checks run at most this often per channel.
pub const CHECK_INTERVAL_SECONDS: u64 = 24 * 60 * 60;

pub struct Release {
    pub tag: String,
    pub prerelease: bool,
    pub draft: bool,
    /// The release's archive for this platform, when the feed lists a trusted one.
    pub archive: Option<Archive>,
}

/// A release archive and the SHA-256 its bytes must have, as lowercase hex.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Archive {
    pub url: String,
    pub sha256: String,
}

/// The archive `name` at `url` with `digest`, when it is this platform's archive of `tag`
/// in Lino's own repository and its digest is a SHA-256. Anything else is not installed.
pub fn trusted_archive(
    tag: &str,
    platform: &str,
    name: &str,
    url: &str,
    digest: &str,
) -> Option<Archive> {
    let expected = format!("Lino-{tag}-{platform}.zip");
    let sha256 = digest.strip_prefix("sha256:")?;
    let hex = sha256.len() == 64
        && sha256
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
    (name == expected && url == format!("{REPOSITORY}/releases/download/{tag}/{expected}") && hex)
        .then(|| Archive {
            url: url.to_owned(),
            sha256: sha256.to_owned(),
        })
}

/// The release a tag names on GitHub, for its notes and manual downloads.
pub fn release_page(tag: &str) -> String {
    let mut encoded = String::with_capacity(tag.len());
    for byte in tag.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    format!("{REPOSITORY}/releases/tag/{encoded}")
}

fn parse(version: &str) -> Option<Version> {
    Version::parse(version.strip_prefix('v').unwrap_or(version)).ok()
}

pub fn newest_release<'a>(
    current: &str,
    releases: &'a [Release],
    include_prereleases: bool,
) -> Result<Option<(&'a Release, bool)>, &'static str> {
    let current = parse(current).ok_or("Invalid installed application version")?;
    let latest = releases
        .iter()
        .filter(|release| !release.draft)
        .filter_map(|release| {
            let version = parse(&release.tag)?;
            (include_prereleases || (!release.prerelease && version.pre.is_empty()))
                .then_some((release, version))
        })
        .max_by(|(_, left), (_, right)| left.cmp_precedence(right));
    Ok(latest.map(|(release, version)| (release, version.cmp_precedence(&current).is_gt())))
}

/// Whether `version` (a tag such as `v0.6.0`) is newer than the installed `current`. A
/// version either cannot be read as is not newer, so nothing unreadable is installed.
pub fn is_newer(version: &str, current: &str) -> bool {
    match (parse(version), parse(current)) {
        (Some(version), Some(current)) => version.cmp_precedence(&current).is_gt(),
        _ => false,
    }
}

/// Whether an automatic check is due, given when the last one was attempted. A clock set
/// back before that attempt makes it due rather than silencing checks until it catches up.
pub fn check_due(last_attempt: Option<u64>, now: u64) -> bool {
    match last_attempt {
        Some(last) => now < last || now - last >= CHECK_INTERVAL_SECONDS,
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn release(tag: &str, prerelease: bool, draft: bool) -> Release {
        Release {
            tag: tag.into(),
            prerelease,
            draft,
            archive: None,
        }
    }
    #[test]
    fn release_selection_obeys_numeric_versions_channels_and_never_downgrades() {
        let releases = [
            release("v0.0.9", false, false),
            release("v0.0.10", false, false),
            release("v1.0.0-beta.2", true, false),
            release("v2.0.0", false, true),
            release("../../unsafe", false, false),
        ];
        assert_eq!(
            newest_release("0.0.9", &releases, false)
                .unwrap()
                .map(|(r, n)| (r.tag.as_str(), n)),
            Some(("v0.0.10", true))
        );
        assert_eq!(
            newest_release("1.0.0", &releases, true)
                .unwrap()
                .map(|(r, n)| (r.tag.as_str(), n)),
            Some(("v1.0.0-beta.2", false))
        );
        assert!(
            !newest_release("0.0.10+local", &releases[..2], false)
                .unwrap()
                .unwrap()
                .1
        );
        assert!(
            newest_release("0.0.4", &[release("v0.0.5", true, false)], false)
                .unwrap()
                .is_none()
        );
        assert!(newest_release("unknown", &releases, true).is_err());
    }

    #[test]
    fn only_this_platforms_archive_from_the_repository_with_a_sha256_is_trusted() {
        let digest = format!("sha256:{}", "ab".repeat(32));
        let url = |name: &str| format!("{REPOSITORY}/releases/download/v0.6.0/{name}");
        let zip = "Lino-v0.6.0-macos-arm64.zip";
        assert_eq!(
            trusted_archive("v0.6.0", "macos-arm64", zip, &url(zip), &digest),
            Some(Archive {
                url: url(zip),
                sha256: "ab".repeat(32)
            })
        );
        let dmg = "Lino-v0.6.0-macos-arm64.dmg";
        assert!(trusted_archive("v0.6.0", "macos-arm64", dmg, &url(dmg), &digest).is_none());
        assert!(trusted_archive("v0.6.0", "linux-x64", zip, &url(zip), &digest).is_none());
        let elsewhere = format!("https://example.com/{zip}");
        assert!(trusted_archive("v0.6.0", "macos-arm64", zip, &elsewhere, &digest).is_none());
        let upper = format!("sha256:{}", "AB".repeat(32));
        assert!(trusted_archive("v0.6.0", "macos-arm64", zip, &url(zip), &upper).is_none());
        assert!(trusted_archive("v0.6.0", "macos-arm64", zip, &url(zip), "sha256:ab").is_none());
        assert!(trusted_archive("v0.6.0", "macos-arm64", zip, &url(zip), "md5:ab").is_none());
    }

    #[test]
    fn newer_never_installs_an_unreadable_or_older_version() {
        assert!(is_newer("v0.6.0", "0.5.0"));
        assert!(is_newer("v0.6.0-beta.1", "0.5.0"));
        assert!(!is_newer("v0.5.0", "0.5.0"));
        assert!(!is_newer("v0.5.0+build", "0.5.0"));
        assert!(!is_newer("v0.4.9", "0.5.0"));
        assert!(!is_newer("../evil", "0.5.0"));
    }

    #[test]
    fn checks_are_due_daily_and_after_the_clock_moves_back() {
        assert!(check_due(None, 100));
        assert!(!check_due(Some(100), 100 + CHECK_INTERVAL_SECONDS - 1));
        assert!(check_due(Some(100), 100 + CHECK_INTERVAL_SECONDS));
        assert!(check_due(Some(100), 50));
    }

    #[test]
    fn release_pages_escape_the_tag() {
        assert_eq!(
            release_page("v0.6.0"),
            format!("{REPOSITORY}/releases/tag/v0.6.0")
        );
        assert_eq!(
            release_page("a/b"),
            format!("{REPOSITORY}/releases/tag/a%2Fb")
        );
    }
}
