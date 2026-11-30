//! Folders in the sidebar, listings, Quick Open search, and where an opened file goes.
use crate::{
    host::{script_string, Host, Initial},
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
    pub fn root(&self, id: WindowId) -> Option<String> {
        self.windows
            .get(&id)?
            .folder
            .as_ref()
            .map(|folder| folder.root())
    }
    pub fn choose_folder(&mut self, id: WindowId) {
        let dialog = rfd::FileDialog::new();
        let dialog = match self.windows.get(&id) {
            Some(doc) => dialog.set_parent(&doc.window),
            None => dialog,
        };
        if let Some(path) = dialog.pick_folder() {
            self.open_folder(id, &path);
        }
    }
    fn update_locations(&mut self, id: WindowId, edit: impl FnOnce(&mut Vec<String>)) {
        if let Ok(snapshot) = self.runtime.navigation() {
            let mut values = snapshot.values.clone();
            edit(&mut values.locations);
            values.locations.truncate(32);
            if let Err(error) = self.runtime.update_navigation(snapshot.revision, values) {
                self.report(id, &error.message);
            }
        }
    }
    pub fn open_folder(&mut self, id: WindowId, path: &Path) {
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
        self.show_folder(id, Some(folder));
        for other in self
            .windows
            .keys()
            .copied()
            .filter(|other| *other != id)
            .collect::<Vec<_>>()
        {
            self.push_folders(other);
        }
    }
    pub fn show_folder(&mut self, id: WindowId, folder: Option<Arc<WorkspaceRuntime>>) {
        let proxy = self.proxy.clone();
        let Some(doc) = self.windows.get_mut(&id) else {
            return;
        };
        if let Some(previous) = doc.folder.take() {
            previous.unwatch();
        }
        if let Some(folder) = &folder {
            let proxy = Mutex::new(proxy);
            let _ = folder.watch(Arc::new(move || {
                if let Ok(proxy) = proxy.lock() {
                    let _ = proxy.send_event(UserEvent::FolderChanged(id));
                }
            }));
        }
        doc.folder = folder;
        self.push_folders(id);
    }
    pub fn push_folders(&self, id: WindowId) {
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
    pub fn set_navigation(&mut self, id: WindowId, values: &Value) {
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
        for window in self.windows.keys().copied().collect::<Vec<_>>() {
            match self.root(window) {
                Some(root) if locations.contains(&root) => self.push_folders(window),
                _ => {
                    let next = locations
                        .iter()
                        .find_map(|location| WorkspaceRuntime::open(Path::new(location)).ok());
                    self.show_folder(window, next.map(Arc::new));
                }
            }
        }
    }
    /// The open document's path relative to the shown folder, for highlighting its row.
    pub fn current_entry(&self, id: WindowId) -> Option<String> {
        let doc = self.windows.get(&id)?;
        let path = self
            .runtime
            .document_path(doc.document.session.as_deref()?)
            .ok()??;
        let root = self.root(id)?;
        let relative = Path::new(&path).strip_prefix(&root).ok()?;
        Some(relative.to_string_lossy().replace('\\', "/"))
    }
    pub fn open_entry(&mut self, id: WindowId, relative: &str) {
        let Some(folder) = self.windows.get(&id).and_then(|doc| doc.folder.clone()) else {
            return;
        };
        match folder.path(relative) {
            Ok(path) => self.open_here(id, PathBuf::from(path)),
            Err(error) => self.report(id, &error.message),
        }
    }
    /// Brings forward the window that already has `path`; true when there was one.
    fn focus_open(&mut self, path: &Path) -> bool {
        let Ok(Some(session)) = self.runtime.file_session(path) else {
            return false;
        };
        let Some((&id, doc)) = self
            .windows
            .iter()
            .find(|(_, doc)| doc.document.session.as_deref() == Some(session.as_str()))
        else {
            return false;
        };
        doc.window.set_focus();
        self.active = Some(id);
        let _ = self.runtime.note_navigation_file(path);
        true
    }
    /// The sidebar and Quick Open switch this window's document, as an editor without tabs
    /// does: the file's own window comes forward if it is already open elsewhere.
    pub fn open_here(&mut self, id: WindowId, path: PathBuf) {
        if !editable_file(&path.to_string_lossy()) {
            return open_externally(&path, false);
        }
        if let Err(error) = self.runtime.validate_document_file(&path) {
            return self.report(id, &error.message);
        }
        if !self.focus_open(&path) {
            self.replace(id, Some(path));
        }
    }
    /// Where a file opens, as in the macOS host: the window that already has it, else this
    /// window when it holds an untouched new document, else a new window. Pictures and PDFs
    /// open in their default app.
    pub fn open_path(&mut self, origin: Option<WindowId>, path: PathBuf) {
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
            self.windows
                .get(id)
                .is_some_and(|doc| doc.editor_ready && !doc.busy)
        }) {
            Some(id) => self.open_if_empty(id, path),
            None => self.pending.push(Initial::Open(path)),
        }
    }
    pub fn list(&self, id: WindowId, relative: &str) {
        let Some(folder) = self.windows.get(&id).and_then(|doc| doc.folder.clone()) else {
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
    pub fn search(&mut self, id: WindowId, request: u64, query: &str) {
        let root = self.root(id);
        let runtime = self.runtime.clone();
        let proxy = self.proxy.clone();
        let Some(doc) = self.windows.get_mut(&id) else {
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
