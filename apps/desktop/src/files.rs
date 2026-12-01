//! Folders in the sidebar, listings, Quick Open search, and where an opened file goes.
use crate::{
    host::{script_string, Host, Initial, Placement, TabId},
    UserEvent,
};
use lino_runtime::{
    navigation::{browsable_file, editable_file, parse_navigation_values},
    workspace::WorkspaceRuntime,
};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tao::window::WindowId;

/// Opens a file the editor does not edit (a picture or PDF) in the system's default app,
/// or with `reveal`, shows it in the file manager.
pub fn open_externally(path: &Path, reveal: bool) {
    let mut command = if cfg!(target_os = "macos") {
        let mut command = std::process::Command::new("open");
        if reveal {
            command.arg("-R");
        }
        command
    } else if cfg!(windows) {
        let mut command = std::process::Command::new("explorer");
        if reveal {
            command.arg("/select,");
        }
        command
    } else {
        std::process::Command::new("xdg-open")
    };
    let _ = command.arg(path).spawn();
}

/// Serialises navigation preferences the way the runtime reads them back.
fn navigation_json(snapshot: &lino_runtime::navigation::NavigationSnapshot) -> Value {
    serde_json::to_value(snapshot)
        .map(|value| value["values"].clone())
        .unwrap_or_default()
}

impl Host {
    /// The window's folder, shared by its tabs.
    fn folder(&self, id: TabId) -> Option<Arc<WorkspaceRuntime>> {
        self.frames.get(&self.tabs.get(&id)?.frame)?.folder.clone()
    }
    pub fn root(&self, id: TabId) -> Option<String> {
        self.folder(id).map(|folder| folder.root())
    }
    pub fn choose_folder(&mut self, id: TabId) {
        let dialog = rfd::FileDialog::new();
        let dialog = match self.tabs.get(&id) {
            Some(doc) => dialog.set_parent(doc.window.as_ref()),
            None => dialog,
        };
        if let Some(path) = dialog.pick_folder() {
            self.open_folder(id, &path);
        }
    }
    fn update_locations(&mut self, id: TabId, edit: impl FnOnce(&mut Vec<String>)) {
        if let Ok(snapshot) = self.runtime.navigation() {
            let mut values = snapshot.values.clone();
            edit(&mut values.locations);
            values.locations.truncate(32);
            if let Err(error) = self.runtime.update_navigation(snapshot.revision, values) {
                self.report(id, &error.message);
            }
        }
    }
    pub fn open_folder(&mut self, id: TabId, path: &Path) {
        let folder = match WorkspaceRuntime::open(path) {
            Ok(folder) => Arc::new(folder),
            Err(error) => return self.report(id, &error.message),
        };
        let root = folder.root();
        // The chosen folder leads the shared folder list, so new windows show it too.
        self.update_locations(id, |locations| {
            locations.retain(|location| location != &root);
            locations.insert(0, root.clone());
        });
        let Some(frame) = self.tabs.get(&id).map(|tab| tab.frame) else {
            return;
        };
        self.show_folder(frame, Some(folder));
        let others: Vec<TabId> = self
            .tabs
            .iter()
            .filter(|(_, tab)| tab.frame != frame)
            .map(|(id, _)| *id)
            .collect();
        for other in others {
            self.push_folders(other);
        }
    }
    /// Shows `folder` in every tab's sidebar of the window, watching it for changes.
    pub fn show_folder(&mut self, frame: WindowId, folder: Option<Arc<WorkspaceRuntime>>) {
        let proxy = self.proxy.clone();
        let Some(entry) = self.frames.get_mut(&frame) else {
            return;
        };
        if let Some(previous) = entry.folder.take() {
            previous.unwatch();
        }
        if let Some(folder) = &folder {
            let proxy = Mutex::new(proxy);
            let _ = folder.watch(Arc::new(move || {
                if let Ok(proxy) = proxy.lock() {
                    let _ = proxy.send_event(UserEvent::FolderChanged(frame));
                }
            }));
        }
        entry.folder = folder;
        entry.sidebar_view = Value::Null;
        for page in entry.pages() {
            self.push_folders(page);
        }
    }
    /// Runs a page script in every page of a window, its spare included.
    pub fn shell_frame(&self, frame: WindowId, script: &str) {
        for page in self
            .frames
            .get(&frame)
            .map(|frame| frame.pages())
            .unwrap_or_default()
        {
            self.shell(page, script);
        }
    }
    pub fn push_folders(&self, id: TabId) {
        let navigation = self.runtime.navigation().ok();
        self.shell_update(
            id,
            json!({
                "root": self.root(id),
                "navigation": navigation.map(|snapshot| json!({ "revision": snapshot.revision, "values": navigation_json(&snapshot) })),
                "current": self.current_entry(id),
            }),
        );
    }
    pub fn set_navigation(&mut self, id: TabId, values: &Value) {
        let Ok(snapshot) = self.runtime.navigation() else {
            return;
        };
        let parsed = match parse_navigation_values(&values.to_string()) {
            Ok(parsed) => parsed,
            Err(error) => return self.report(id, &error.to_string()),
        };
        if let Err(error) = self.runtime.update_navigation(snapshot.revision, parsed) {
            return self.report(id, &error.message);
        }
        let locations = self
            .runtime
            .navigation()
            .map(|snapshot| snapshot.values.locations.clone())
            .unwrap_or_default();
        // A removed folder stops being shown; the next one in the list takes its place.
        for frame in self.frames.keys().copied().collect::<Vec<_>>() {
            let root = self.frames[&frame]
                .folder
                .as_ref()
                .map(|folder| folder.root());
            match root {
                Some(root) if locations.contains(&root) => {
                    for page in self.frames[&frame].pages() {
                        self.push_folders(page);
                    }
                }
                _ => {
                    let next = locations
                        .iter()
                        .find_map(|location| WorkspaceRuntime::open(Path::new(location)).ok());
                    self.show_folder(frame, next.map(Arc::new));
                }
            }
        }
    }
    /// The open document's path relative to the shown folder, for highlighting its row.
    pub fn current_entry(&self, id: TabId) -> Option<String> {
        let doc = self.tabs.get(&id)?;
        let path = self
            .runtime
            .document_path(doc.document.session.as_deref()?)
            .ok()??;
        let root = self.root(id)?;
        let relative = Path::new(&path).strip_prefix(&root).ok()?;
        Some(relative.to_string_lossy().replace('\\', "/"))
    }
    pub fn open_entry(&mut self, id: TabId, relative: &str) {
        let Some(folder) = self.folder(id) else {
            return;
        };
        match folder.path(relative) {
            Ok(path) => self.open_here(id, PathBuf::from(path)),
            Err(error) => self.report(id, &error.message),
        }
    }
    /// Shows the tab that already has `path`, bringing its window forward; true when there
    /// was one.
    fn focus_open(&mut self, path: &Path) -> bool {
        let Ok(Some(session)) = self.runtime.file_session(path) else {
            return false;
        };
        let Some((&id, doc)) = self
            .tabs
            .iter()
            .find(|(_, doc)| doc.document.session.as_deref() == Some(session.as_str()))
        else {
            return false;
        };
        doc.window.set_focus();
        self.select_tab(id);
        let _ = self.runtime.note_navigation_file(path);
        true
    }
    /// The sidebar and Quick Open open a file in a new tab, or show its tab when it is
    /// already open; an untouched new document in this tab is replaced instead.
    pub fn open_here(&mut self, id: TabId, path: PathBuf) {
        if !editable_file(&path.to_string_lossy()) {
            return open_externally(&path, false);
        }
        if let Err(error) = self.runtime.validate_document_file(&path) {
            return self.report(id, &error.message);
        }
        if !self.focus_open(&path) {
            self.open_if_empty(id, path);
        }
    }
    /// Where a file opens: the tab that already has it, else this tab when it holds an
    /// untouched new document, else a new tab. Pictures and PDFs open in their default app.
    pub fn open_path(&mut self, origin: Option<TabId>, path: PathBuf) {
        if !editable_file(&path.to_string_lossy()) {
            return open_externally(&path, false);
        }
        if let Err(error) = self.runtime.validate_document_file(&path) {
            return match origin {
                Some(id) => self.report(id, &error.message),
                None => eprintln!("{}", error.message),
            };
        }
        if self.focus_open(&path) {
            return;
        }
        match origin.filter(|id| {
            self.tabs
                .get(id)
                .is_some_and(|doc| doc.editor_ready && !doc.busy)
        }) {
            Some(id) => self.open_if_empty(id, path),
            None => self.pending.push((Placement::Tab, Initial::Open(path))),
        }
    }
    pub fn list(&self, id: TabId, relative: &str) {
        let Some(folder) = self.folder(id) else {
            return;
        };
        let relative = relative.to_owned();
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let (entries, truncated) = match folder.list(&relative, false) {
                Ok(listing) => (
                    listing
                        .entries
                        .iter()
                        .filter(|entry| entry.directory || browsable_file(&entry.name))
                        .map(|entry| {
                            json!({ "path": entry.path, "name": entry.name, "directory": entry.directory })
                        })
                        .collect::<Vec<_>>(),
                    listing.truncated,
                ),
                Err(_) => (vec![], false),
            };
            let _ = proxy.send_event(UserEvent::Eval(
                id,
                format!(
                    "window.shell.listing({}, {}, {truncated})",
                    script_string(&relative),
                    Value::Array(entries)
                ),
            ));
        });
    }
    pub fn search(&mut self, id: TabId, request: u64, query: &str) {
        let root = self.root(id);
        let runtime = self.runtime.clone();
        let proxy = self.proxy.clone();
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        doc.search.store(true, Ordering::Relaxed);
        let cancelled = Arc::new(AtomicBool::new(false));
        doc.search = cancelled.clone();
        let current = doc
            .document
            .session
            .as_deref()
            .and_then(|session| runtime.document_path(session).ok().flatten());
        let query = query.to_owned();
        std::thread::spawn(move || {
            let files = runtime
                .quick_files(
                    &query,
                    root.as_deref().map(Path::new),
                    current.as_deref(),
                    &cancelled,
                )
                .map(|results| results.files)
                .unwrap_or_default();
            if cancelled.load(Ordering::Relaxed) {
                return;
            }
            let files = serde_json::to_value(files).unwrap_or_default();
            let _ = proxy.send_event(UserEvent::Eval(
                id,
                format!("window.shell.results({request}, {files})"),
            ));
        });
    }
}
