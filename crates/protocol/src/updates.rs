use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// A release archive Lino may download and install, with the SHA-256 its bytes must have.
#[derive(Clone, Debug, Deserialize, Serialize, TS)]
pub struct UpdateArchive {
    pub url: String,
    pub sha256: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, TS)]
pub struct UpdateRelease {
    pub version: String,
    /// The release's page on GitHub, with its notes and downloads.
    pub url: String,
    pub prerelease: bool,
    /// This platform's archive, when the feed lists a trusted one.
    pub archive: Option<UpdateArchive>,
}

#[derive(Clone, Debug, Deserialize, Serialize, TS)]
pub struct UpdateCheck {
    pub newer: bool,
    pub release: Option<UpdateRelease>,
}

/// Where updating stands, as the Updates page and the status line draw it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum UpdatePhase {
    /// Nothing checked since launch.
    #[default]
    Idle,
    Checking,
    /// The newest release on the channel is installed.
    Current,
    /// A newer release that this copy of Lino cannot install itself; `manual` says why.
    Available,
    Downloading,
    /// A newer release is downloaded and verified; it installs when Lino quits.
    Ready,
    Failed,
}

/// Why Lino cannot replace itself, so a newer release is offered as a download instead.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ManualInstall {
    /// A development build, which never replaces itself.
    Development,
    /// macOS runs the app from a temporary read-only copy until it is moved to Applications.
    Translocated,
    /// The folder holding the app cannot be written, such as a disk image.
    ReadOnly,
    /// No in-app installer on this platform yet.
    Unsupported,
}

/// What went wrong, for the page to explain in the interface language.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum UpdateFailure {
    /// Offline, refused or too slow.
    Network,
    RateLimited,
    /// The server answered with another HTTP status; see `UpdateStatus::http_status`.
    Http,
    /// The release list could not be read.
    InvalidResponse,
    /// The download's bytes did not match the published SHA-256.
    Corrupt,
    /// The downloaded app is not a validly signed Lino of the expected version.
    Unverified,
    /// The download could not be written or unpacked.
    Disk,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, TS)]
pub struct UpdateStatus {
    /// The installed version.
    pub current: String,
    pub phase: UpdatePhase,
    /// The newer (or, when current, the newest) release's version and page.
    pub version: Option<String>,
    pub release_url: Option<String>,
    pub prerelease: bool,
    /// How much of the download has arrived, from 0 to 1, when its size is known.
    pub progress: Option<f64>,
    pub failure: Option<UpdateFailure>,
    pub http_status: Option<u16>,
    pub manual: Option<ManualInstall>,
    /// When a check last succeeded, in seconds since 1970.
    #[ts(type = "number | null")]
    pub last_checked: Option<u64>,
}
