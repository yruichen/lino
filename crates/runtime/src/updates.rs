//! Updating Lino: checking the release feed, downloading and verifying a newer release
//! into a staging folder, and installing it over the running app when Lino quits. Each
//! step goes online or touches the disk, so the host calls them off the window thread,
//! except `install`, which runs once every window has closed.
use lino_adapters::{
    settings::FileSettings,
    updates::{self as io, Location, UpdateError},
};
use lino_application::updates::{self as rules, Release};
use lino_protocol::{ManualInstall, UpdateArchive, UpdateCheck, UpdateFailure, UpdateRelease};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::{SystemTime, UNIX_EPOCH},
};

/// The released app's bundle identifier; a downloaded app must carry it.
const IDENTIFIER: &str = "dev.lino.desktop";
/// The archive this build installs, by the name releases give it.
const PLATFORM: Option<&str> = if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
    Some("macos-arm64")
} else {
    None
};
const SCHEMA_VERSION: u32 = 1;

/// Why a step failed, as the Updates page explains it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UpdateProblem {
    pub failure: UpdateFailure,
    pub http_status: Option<u16>,
}

impl From<UpdateError> for UpdateProblem {
    fn from(error: UpdateError) -> Self {
        let failure = match error {
            UpdateError::Network | UpdateError::Cancelled => UpdateFailure::Network,
            UpdateError::RateLimited => UpdateFailure::RateLimited,
            UpdateError::Http(_) => UpdateFailure::Http,
            UpdateError::InvalidResponse => UpdateFailure::InvalidResponse,
            UpdateError::Corrupt => UpdateFailure::Corrupt,
            UpdateError::Unverified => UpdateFailure::Unverified,
            UpdateError::Disk | UpdateError::Unsupported => UpdateFailure::Disk,
        };
        let http_status = match error {
            UpdateError::Http(code) => Some(code),
            _ => None,
        };
        Self {
            failure,
            http_status,
        }
    }
}

#[derive(Deserialize)]
struct FeedRelease {
    tag_name: String,
    prerelease: bool,
    draft: bool,
    #[serde(default)]
    assets: Vec<FeedAsset>,
}

#[derive(Deserialize)]
struct FeedAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    digest: String,
}

/// The newest release on the channel in the feed's JSON, and whether it is newer than
/// `current`.
pub fn evaluate(
    json: &str,
    current: &str,
    include_prereleases: bool,
) -> Result<UpdateCheck, UpdateFailure> {
    if json.len() > 2 * 1024 * 1024 {
        return Err(UpdateFailure::InvalidResponse);
    }
    let input: Vec<FeedRelease> =
        serde_json::from_str(json).map_err(|_| UpdateFailure::InvalidResponse)?;
    let releases: Vec<_> = input
        .into_iter()
        .map(|value| Release {
            archive: PLATFORM.and_then(|platform| {
                value.assets.iter().find_map(|asset| {
                    rules::trusted_archive(
                        &value.tag_name,
                        platform,
                        &asset.name,
                        &asset.browser_download_url,
                        &asset.digest,
                    )
                })
            }),
            tag: value.tag_name,
            prerelease: value.prerelease,
            draft: value.draft,
        })
        .collect();
    let result = rules::newest_release(current, &releases, include_prereleases)
        .map_err(|_| UpdateFailure::InvalidResponse)?;
    Ok(UpdateCheck {
        newer: result.is_some_and(|(_, newer)| newer),
        release: result.map(|(release, _)| UpdateRelease {
            version: release.tag.clone(),
            url: rules::release_page(&release.tag),
            prerelease: release.prerelease || release.tag.contains('-'),
            archive: release.archive.as_ref().map(|archive| UpdateArchive {
                url: archive.url.clone(),
                sha256: archive.sha256.clone(),
            }),
        }),
    })
}

/// Reads the public release feed and finds the newest release on the channel.
pub fn check(current: &str, include_prereleases: bool) -> Result<UpdateCheck, UpdateProblem> {
    let json = io::fetch_feed(current)?;
    evaluate(&json, current, include_prereleases).map_err(|failure| UpdateProblem {
        failure,
        http_status: None,
    })
}

/// Where the running app can be replaced, or why it cannot. `release` is false for a
/// development build, which never replaces itself.
pub fn installer(release: bool) -> Result<PathBuf, ManualInstall> {
    if !release {
        return Err(ManualInstall::Development);
    }
    if PLATFORM.is_none() {
        return Err(ManualInstall::Unsupported);
    }
    match io::location() {
        Location::Bundle(app) => Ok(app),
        Location::Translocated => Err(ManualInstall::Translocated),
        Location::ReadOnly => Err(ManualInstall::ReadOnly),
        Location::Unsupported => Err(ManualInstall::Unsupported),
    }
}

/// A newer release downloaded and checked, waiting in the staging folder to be installed.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Staged {
    pub version: String,
    pub prerelease: bool,
    /// The release's page, for its notes.
    pub url: String,
    #[serde(skip)]
    folder: PathBuf,
}

impl Staged {
    fn app(&self) -> PathBuf {
        self.folder.join("app/Lino.app")
    }
}

fn record(folder: &Path) -> FileSettings {
    FileSettings::new(&folder.join("staged.json"))
}

/// Removes whatever the staging folder holds.
pub fn discard(folder: &Path) {
    let _ = std::fs::remove_dir_all(folder);
}

/// Downloads `release` into `folder`, checks its SHA-256, unpacks it and checks the app
/// is a signed Lino of that version. Whatever was staged before is replaced.
pub fn stage(
    release: &UpdateRelease,
    current: &str,
    folder: &Path,
    progress: &mut dyn FnMut(u64, Option<u64>),
    cancel: &AtomicBool,
) -> Result<Staged, UpdateProblem> {
    let archive = release.archive.as_ref().ok_or(UpdateError::Unsupported)?;
    if !rules::is_newer(&release.version, current) {
        return Err(UpdateError::Unverified.into());
    }
    discard(folder);
    let zip = folder.join("download/Lino.zip");
    let staged = (|| {
        io::download(
            &archive.url,
            &archive.sha256,
            current,
            &zip,
            progress,
            cancel,
        )?;
        let app = io::unpack(&zip, &folder.join("app"))?;
        let version = release.version.trim_start_matches('v');
        io::verify_app(&app, IDENTIFIER, version)?;
        let _ = std::fs::remove_dir_all(folder.join("download"));
        let staged = Staged {
            version: release.version.clone(),
            prerelease: release.prerelease,
            url: release.url.clone(),
            folder: folder.to_owned(),
        };
        let bytes = serde_json::to_vec(&staged).map_err(|_| UpdateError::Disk)?;
        record(folder).save(&bytes).map_err(|_| UpdateError::Disk)?;
        Ok::<_, UpdateError>(staged)
    })();
    if staged.is_err() {
        discard(folder);
    }
    Ok(staged?)
}

/// The update staged at an earlier launch, if it is still newer than this app and on the
/// channel. One that is not is removed.
pub fn staged(folder: &Path, current: &str, include_prereleases: bool) -> Option<Staged> {
    let bytes = record(folder).load().ok().flatten()?;
    let found = serde_json::from_slice::<Staged>(&bytes)
        .ok()
        .map(|staged| Staged {
            folder: folder.to_owned(),
            ..staged
        })
        .filter(|staged| {
            rules::is_newer(&staged.version, current)
                && (include_prereleases || !staged.prerelease)
                && staged.app().is_dir()
        });
    if found.is_none() {
        discard(folder);
    }
    found
}

/// Checks the staged app again and puts it in place of `app`. The staging folder is
/// emptied either way: a staged app that cannot be installed is not tried again.
pub fn install(staged: &Staged, app: &Path) -> Result<(), UpdateProblem> {
    let result = io::verify_app(
        &staged.app(),
        IDENTIFIER,
        staged.version.trim_start_matches('v'),
    )
    .and_then(|()| io::replace_app(&staged.app(), app));
    discard(&staged.folder);
    Ok(result?)
}

/// Starts `app` once this process has exited.
pub fn relaunch(app: &Path) {
    io::relaunch_after_exit(app);
}

/// Seconds since 1970, as the schedule keeps time.
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default()
}

#[derive(Default, Serialize, Deserialize)]
struct Times {
    attempt: Option<u64>,
    success: Option<u64>,
}

#[derive(Default, Serialize, Deserialize)]
struct ScheduleFile {
    schema_version: u32,
    channels: HashMap<String, Times>,
}

/// When each channel was last checked, so automatic checks run at most once a day.
pub struct Schedule {
    store: Option<FileSettings>,
    file: ScheduleFile,
}

fn channel(beta: bool) -> &'static str {
    if beta {
        "beta"
    } else {
        "stable"
    }
}

impl Schedule {
    /// The record at `path`. One this build cannot read is left alone and not written.
    pub fn open(path: &Path) -> Self {
        let store = FileSettings::new(path);
        match store.load() {
            Ok(None) => Self {
                store: Some(store),
                file: ScheduleFile {
                    schema_version: SCHEMA_VERSION,
                    ..Default::default()
                },
            },
            Ok(Some(bytes)) => match serde_json::from_slice::<ScheduleFile>(&bytes) {
                Ok(file) if file.schema_version == SCHEMA_VERSION => Self {
                    store: Some(store),
                    file,
                },
                _ => Self::unsaved(),
            },
            Err(_) => Self::unsaved(),
        }
    }
    fn unsaved() -> Self {
        Self {
            store: None,
            file: ScheduleFile::default(),
        }
    }
    pub fn due(&self, beta: bool, now: u64) -> bool {
        rules::check_due(self.times(beta).and_then(|times| times.attempt), now)
    }
    pub fn last_success(&self, beta: bool) -> Option<u64> {
        self.times(beta).and_then(|times| times.success)
    }
    pub fn attempted(&mut self, beta: bool, now: u64) {
        self.edit(beta, |times| times.attempt = Some(now));
    }
    pub fn succeeded(&mut self, beta: bool, now: u64) {
        self.edit(beta, |times| times.success = Some(now));
    }
    fn times(&self, beta: bool) -> Option<&Times> {
        self.file.channels.get(channel(beta))
    }
    fn edit(&mut self, beta: bool, change: impl FnOnce(&mut Times)) {
        change(self.file.channels.entry(channel(beta).into()).or_default());
        if let (Some(store), Ok(bytes)) = (&self.store, serde_json::to_vec(&self.file)) {
            let _ = store.save(&bytes);
        }
    }
}
