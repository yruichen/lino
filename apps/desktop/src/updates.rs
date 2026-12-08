//! Updating Lino: checks run when asked, or once a day when automatic checks are on; a
//! newer release downloads and is verified in the background, and installs when Lino
//! quits, or at once with Restart to Update. The runtime does the work off this thread;
//! the host keeps where it stands and shows it in Settings, the status line and the menu.
//!
//! One task (a check, then its download) runs at a time. A task that is replaced is
//! cancelled and must report back before the next one starts, so two never write to the
//! staging folder together; anything it says meanwhile is ignored.
use crate::{
    host::{Host, Initial, Placement},
    UserEvent,
};
use lino_protocol::{ManualInstall, UpdateCheck, UpdatePhase, UpdateStatus};
use lino_runtime::updates::{self, Schedule, Staged, UpdateProblem};
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

const CURRENT: &str = env!("CARGO_PKG_VERSION");
/// Where every release is listed, for a build that cannot name one.
const RELEASES: &str = "https://github.com/yruichen/lino/releases";

pub enum UpdateEvent {
    Checked(Result<UpdateCheck, UpdateProblem>),
    Progress(u64, Option<u64>),
    Staged(Result<Staged, UpdateProblem>),
}

pub struct Updates {
    pub status: UpdateStatus,
    /// Automated runs never check, download or install.
    enabled: bool,
    automatic: bool,
    beta: bool,
    /// Each task gets a number; only the latest one's results are shown.
    generation: u64,
    /// The task still running, by number, and the flag that cancels it.
    task: Option<(u64, Arc<AtomicBool>)>,
    /// A check asked for while a cancelled task was finishing.
    queued: Option<bool>,
    /// Whether the latest check was asked for, so its result is brought into view.
    manual: bool,
    staged: Option<Staged>,
    installer: Result<PathBuf, ManualInstall>,
    schedule: Schedule,
    folder: PathBuf,
    /// Restart to Update was chosen: Lino opens again once it has quit.
    pub restart: bool,
}

impl Updates {
    /// `data` keeps when checks ran; `folder` holds a downloaded update until it installs.
    pub fn new(
        data: &Path,
        folder: PathBuf,
        values: &lino_protocol::EditorPreferences,
        enabled: bool,
    ) -> Self {
        let beta = values.include_prerelease_updates;
        let schedule = Schedule::open(&data.join("updates.json"));
        let installer = updates::installer(option_env!("LINO_RELEASE").is_some());
        let staged = (enabled && installer.is_ok())
            .then(|| updates::staged(&folder, CURRENT, beta))
            .flatten();
        let mut status = UpdateStatus {
            current: CURRENT.into(),
            last_checked: schedule.last_success(beta),
            ..Default::default()
        };
        if let Some(staged) = &staged {
            status.phase = UpdatePhase::Ready;
            status.version = Some(staged.version.clone());
            status.release_url = Some(staged.url.clone());
            status.prerelease = staged.prerelease;
        }
        Self {
            status,
            enabled,
            automatic: values.automatic_update_checks,
            beta,
            generation: 0,
            task: None,
            queued: None,
            manual: false,
            staged,
            installer,
            schedule,
            folder,
            restart: false,
        }
    }
    fn busy(&self) -> bool {
        self.task.is_some()
    }
    /// Stops the running task; it still reports back before another may start.
    fn cancel(&mut self) {
        self.generation += 1;
        if let Some((_, cancel)) = &self.task {
            cancel.store(true, Ordering::Relaxed);
        }
    }
}

impl Host {
    /// Checks for a newer release. `manual` checks run whatever the schedule says and
    /// bring Settings ▸ Updates into view.
    pub fn check_for_updates(&mut self, manual: bool) {
        let updates = &mut self.updates;
        updates.manual |= manual;
        if !updates.enabled || updates.status.phase == UpdatePhase::Ready {
            return self.show_updates();
        }
        if updates.busy() {
            // A check or download already running answers this request too; one being
            // cancelled is followed by this one.
            if updates.task.as_ref().map(|(id, _)| *id) != Some(updates.generation) {
                updates.queued = Some(manual || updates.queued == Some(true));
            }
            return self.show_updates();
        }
        updates.generation += 1;
        let generation = updates.generation;
        let cancel = Arc::new(AtomicBool::new(false));
        updates.task = Some((generation, cancel));
        let beta = updates.beta;
        updates.schedule.attempted(beta, updates::now());
        updates.status.phase = UpdatePhase::Checking;
        updates.status.failure = None;
        updates.status.http_status = None;
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let checked = updates::check(CURRENT, beta);
            let _ = proxy.send_event(UserEvent::Update(generation, UpdateEvent::Checked(checked)));
        });
        self.show_updates();
    }

    /// Checks when automatic checks are on and none ran on this channel in the last day.
    pub fn check_for_updates_if_due(&mut self) {
        let updates = &self.updates;
        if updates.enabled
            && updates.automatic
            && !updates.busy()
            && updates.status.phase != UpdatePhase::Ready
            && updates.schedule.due(updates.beta, updates::now())
        {
            self.check_for_updates(false);
        }
    }

    pub fn update_event(&mut self, generation: u64, event: UpdateEvent) {
        let finished = !matches!(event, UpdateEvent::Progress(..));
        let updates = &mut self.updates;
        if finished
            && updates
                .task
                .as_ref()
                .is_some_and(|(id, _)| *id == generation)
        {
            updates.task = None;
        }
        if generation != updates.generation {
            if let Some(manual) = updates.queued.take().filter(|_| !updates.busy()) {
                self.check_for_updates(manual);
            }
            return;
        }
        let status = &mut updates.status;
        match event {
            UpdateEvent::Checked(Ok(check)) => {
                let now = updates::now();
                updates.schedule.succeeded(updates.beta, now);
                status.last_checked = Some(now);
                status.progress = None;
                status.manual = None;
                let Some(release) = check.release else {
                    status.phase = UpdatePhase::Current;
                    status.version = None;
                    return self.show_updates();
                };
                status.version = Some(release.version.clone());
                status.release_url = Some(release.url.clone());
                status.prerelease = release.prerelease;
                if !check.newer {
                    status.phase = UpdatePhase::Current;
                    return self.show_updates();
                }
                let installer = match (&updates.installer, &release.archive) {
                    (Ok(_), Some(_)) => Ok(()),
                    (Err(reason), _) => Err(*reason),
                    (Ok(_), None) => Err(ManualInstall::Unsupported),
                };
                if let Err(reason) = installer {
                    status.phase = UpdatePhase::Available;
                    status.manual = Some(reason);
                    return self.show_updates();
                }
                status.phase = UpdatePhase::Downloading;
                status.progress = Some(0.0);
                let cancel = Arc::new(AtomicBool::new(false));
                updates.task = Some((generation, cancel.clone()));
                let folder = updates.folder.clone();
                let proxy = self.proxy.clone();
                std::thread::spawn(move || {
                    let progress = proxy.clone();
                    let staged = updates::stage(
                        &release,
                        CURRENT,
                        &folder,
                        &mut |received, total| {
                            let _ = progress.send_event(UserEvent::Update(
                                generation,
                                UpdateEvent::Progress(received, total),
                            ));
                        },
                        &cancel,
                    );
                    let _ = proxy
                        .send_event(UserEvent::Update(generation, UpdateEvent::Staged(staged)));
                });
            }
            UpdateEvent::Progress(received, total) => {
                status.progress = total
                    .filter(|total| *total > 0)
                    .map(|total| received as f64 / total as f64);
                // Progress redraws the pages but never brings Settings into view.
                return self.broadcast_updates();
            }
            UpdateEvent::Staged(Ok(staged)) => {
                status.phase = UpdatePhase::Ready;
                status.progress = None;
                updates.staged = Some(staged);
            }
            UpdateEvent::Checked(Err(problem)) | UpdateEvent::Staged(Err(problem)) => {
                eprintln!("update: {:?} {:?}", problem.failure, problem.http_status);
                status.phase = UpdatePhase::Failed;
                status.progress = None;
                status.failure = Some(problem.failure);
                status.http_status = problem.http_status;
            }
        }
        self.show_updates();
    }

    /// The channel or automatic checks changed in Settings.
    pub fn update_preferences_changed(&mut self) {
        let values = &self.preferences.values;
        let updates = &mut self.updates;
        updates.automatic = values.automatic_update_checks;
        if updates.beta != values.include_prerelease_updates {
            updates.beta = values.include_prerelease_updates;
            updates.cancel();
            // A Beta waiting to install is dropped when Beta is turned off.
            if updates
                .staged
                .as_ref()
                .is_some_and(|staged| staged.prerelease && !updates.beta)
            {
                updates.staged = None;
                if !updates.busy() {
                    updates::discard(&updates.folder);
                }
            }
            updates.status = UpdateStatus {
                current: CURRENT.into(),
                last_checked: updates.schedule.last_success(updates.beta),
                ..Default::default()
            };
            if let Some(staged) = &updates.staged {
                updates.status.phase = UpdatePhase::Ready;
                updates.status.version = Some(staged.version.clone());
                updates.status.release_url = Some(staged.url.clone());
                updates.status.prerelease = staged.prerelease;
            }
            self.broadcast_updates();
        }
        self.check_for_updates_if_due();
    }

    /// Sends where updating stands to every page and fits the menu item to it.
    pub fn broadcast_updates(&self) {
        for id in self.tabs.keys() {
            self.shell_update(*id, json!({ "updates": self.updates.status }));
        }
        self.menus
            .fit_updates(self.updates.status.phase == UpdatePhase::Ready);
    }

    /// Redraws, and after a check asked for, shows its result in Settings ▸ Updates.
    fn show_updates(&mut self) {
        self.broadcast_updates();
        if std::mem::take(&mut self.updates.manual) {
            match self.active {
                Some(id) => self.shell(id, "command('settings:updates')"),
                None => self.pending.push((Placement::Window, Initial::Welcome)),
            }
        }
    }

    /// The menu item: restarts into a downloaded update, or checks for one.
    pub fn update_menu(&mut self) {
        if self.updates.staged.is_some() {
            self.restart_to_update();
        } else {
            self.check_for_updates(true);
        }
    }

    pub fn update_message(&mut self, action: &str) {
        match action {
            "check" => self.check_for_updates(true),
            "restart" => self.restart_to_update(),
            "release" => {
                let url = self
                    .updates
                    .status
                    .release_url
                    .as_deref()
                    .unwrap_or(RELEASES);
                if url.starts_with("https://github.com/yruichen/lino/releases") {
                    crate::files::open_externally(Path::new(url), false);
                }
            }
            _ => {}
        }
    }

    /// Quits as ⌘Q does, asking about unsaved documents, then opens the new version.
    fn restart_to_update(&mut self) {
        if self.updates.staged.is_some() && self.updates.enabled {
            self.updates.restart = true;
            self.quit_all();
        }
    }

    /// Once every window has closed: installs a downloaded update, and opens Lino again
    /// after Restart to Update, as the new version or, if installing failed, the old one.
    pub fn finish_updates(&mut self) {
        let updates = &mut self.updates;
        if let Some((_, cancel)) = &updates.task {
            cancel.store(true, Ordering::Relaxed);
        }
        let (Some(staged), Ok(app)) = (updates.staged.take(), updates.installer.clone()) else {
            return;
        };
        if !updates.enabled {
            return;
        }
        let restart = updates.restart;
        if let Err(problem) = updates::install(&staged, &app) {
            eprintln!(
                "update: {:?} installing {}",
                problem.failure, staged.version
            );
            if restart {
                let message = self.text(
                    "updates.installFailed",
                    "Lino could not install version %@. It will open as before; you can download the new version from its release page.",
                    &[&staged.version],
                );
                rfd::MessageDialog::new()
                    .set_level(rfd::MessageLevel::Warning)
                    .set_title("Lino")
                    .set_description(message)
                    .show();
            }
        }
        if restart {
            updates::relaunch(&app);
        }
    }
}
