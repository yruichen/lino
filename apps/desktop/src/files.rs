//! Folders in the sidebar, listings, Quick Open search, and where an opened file goes.
use crate::{
    host::{script_string, Host, Initial, Placement, TabId},
    UserEvent,
};
use lino_runtime::{
    navigation::{browsable_file, editable_file, parse_navigation_values},
    workspace::{Mutation, SearchOptions, WorkspaceRuntime},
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

/// An item's own name, the last part of its path from the folder.
fn base(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or_default()
}

/// Serialises navigation preferences the way the runtime reads them back.
fn navigation_json(snapshot: &lino_runtime::navigation::NavigationSnapshot) -> Value {
    serde_json::to_value(snapshot)
        .map(|value| value["values"].clone())
        .unwrap_or_default()
}

impl Host {
    /// The window's folder, shared by its tabs.
    pub fn folder(&self, id: TabId) -> Option<Arc<WorkspaceRuntime>> {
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
        entry.sidebar_search = Value::Null;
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
        let resorted = parsed.sort != snapshot.values.sort;
        if let Err(error) = self.runtime.update_navigation(snapshot.revision, parsed) {
            return self.report(id, &error.message);
        }
        let locations = self
            .runtime
            .navigation()
            .map(|snapshot| snapshot.values.locations.clone())
            .unwrap_or_default();
        // A new order lists the shown folders again.
        if resorted {
            for page in self.frames.values().flat_map(|frame| frame.pages()) {
                self.shell(page, "refresh()");
            }
        }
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
        // A reading tab stands for its PDF, whether or not its note is beside it.
        let path = match doc.reading.as_ref().or(doc.picture.as_ref()) {
            Some(pdf) => pdf.to_string_lossy().into_owned(),
            // A file still opening has its row already.
            None => match &doc.coming {
                Some(coming) => coming.canonicalize().ok()?.to_string_lossy().into_owned(),
                None => self
                    .runtime
                    .document_path(doc.document.session.as_deref()?)
                    .ok()??,
            },
        };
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
    /// The tab that has the file open.
    pub fn open_tab_of(&self, path: &Path) -> Option<TabId> {
        if lino_runtime::reading::readable(path) {
            return self.reading_tab_of(path);
        }
        if lino_runtime::pictures::viewable(path) {
            return self.picture_tab_of(path);
        }
        let Ok(Some(session)) = self.runtime.file_session(path) else {
            return None;
        };
        self.tabs
            .iter()
            .find(|(_, doc)| doc.document.session.as_deref() == Some(session.as_str()))
            .map(|(id, _)| *id)
    }
    /// Shows the tab that already has `path`, bringing its window forward; true when there
    /// was one.
    pub fn focus_open(&mut self, path: &Path) -> bool {
        let Some((id, doc)) = self
            .open_tab_of(path)
            .and_then(|id| Some((id, self.tabs.get(&id)?)))
        else {
            return false;
        };
        self.bring_forward(&doc.window);
        self.select_tab(id);
        let _ = self.runtime.note_navigation_file(path);
        true
    }
    /// The sidebar and Quick Open open a file in a new tab, or show its tab when it is
    /// already open; an untouched new document in this tab is replaced instead.
    pub fn open_here(&mut self, id: TabId, path: PathBuf) {
        if lino_runtime::reading::readable(&path) {
            return self.open_reading(path, false);
        }
        if lino_runtime::pictures::viewable(&path) {
            return self.open_picture(path, false);
        }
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
    /// A file chosen with File ▸ Open or from a recent list opens where Settings says:
    /// as a tab, or in a window of its own.
    pub fn open_chosen(&mut self, origin: Option<TabId>, path: PathBuf) {
        let own_window = self.preferences.values.open_in == "window";
        self.open_path_in(origin, path, own_window);
    }
    /// Where a file opens: the tab that already has it, else this tab when it holds an
    /// untouched new document, else a new tab. PDFs and pictures open in a tab of their own;
    /// other kinds open in their default app.
    pub fn open_path(&mut self, origin: Option<TabId>, path: PathBuf) {
        self.open_path_in(origin, path, false);
    }
    fn open_path_in(&mut self, origin: Option<TabId>, path: PathBuf, own_window: bool) {
        if lino_runtime::reading::readable(&path) {
            return self.open_reading(path, own_window);
        }
        if lino_runtime::pictures::viewable(&path) {
            return self.open_picture(path, own_window);
        }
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
        if own_window {
            return self.pending.push((Placement::Window, Initial::Open(path)));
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
        let newest_first = self
            .runtime
            .navigation()
            .is_ok_and(|snapshot| snapshot.values.sort == "modified");
        std::thread::spawn(move || {
            let listing = folder.list(&relative, false).map(|mut listing| {
                // Folders stay first; the listing's name order breaks ties.
                if newest_first {
                    listing.entries.sort_by_key(|entry| {
                        (
                            std::cmp::Reverse(entry.directory),
                            std::cmp::Reverse(entry.modified),
                        )
                    });
                }
                listing
            });
            let (entries, truncated) = match listing {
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
    fn create_latex_project(
        &mut self,
        id: TabId,
        folder: Arc<WorkspaceRuntime>,
        target: String,
        template: String,
    ) {
        let item = base(&target).to_owned();
        let runtime = self.runtime.clone();
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let result = folder
                .new_latex_project(&runtime, &target, &template)
                .and_then(|main| folder.path(&main))
                .map(|path| Some(PathBuf::from(path)));
            let _ = proxy.send_event(UserEvent::EntryChanged(id, item, result));
        });
    }
    /// The welcome page's new project, already named: the user says where it goes, and
    /// that folder becomes the window's.
    pub fn place_latex_project(&mut self, id: TabId, name: &str, template: &str) {
        let title = self.text(
            "workspace.projectLocation",
            "Choose where to put the project",
            &[],
        );
        let dialog = rfd::FileDialog::new().set_title(title);
        let dialog = match self.root(id) {
            Some(root) => dialog.set_directory(root),
            None => dialog,
        };
        let dialog = match self.tabs.get(&id) {
            Some(doc) => dialog.set_parent(doc.window.as_ref()),
            None => dialog,
        };
        let Some(place) = dialog.pick_folder() else {
            return;
        };
        let folder = match WorkspaceRuntime::open(&place) {
            Ok(folder) => Arc::new(folder),
            Err(error) => return self.report(id, &error.message),
        };
        self.open_folder(id, &place);
        self.create_latex_project(id, folder, name.to_owned(), template.to_owned());
    }
    /// The sidebar menu's actions on an item of the window's folder, named by its path
    /// from the folder. Changes run off the window thread; `entry_changed` reports them.
    pub fn entry_message(&mut self, id: TabId, kind: &str, message: &Value) {
        let Some(folder) = self.folder(id) else {
            return;
        };
        let text = |name: &str| message[name].as_str().unwrap_or_default().to_owned();
        let path = text("path");
        // The folder itself has its own menu at the sidebar's foot.
        if path.is_empty() && kind != "entry-mutate" {
            return;
        }
        // A new LaTeX project is a folder of files, made whole, whose main file opens.
        if kind == "entry-mutate" && message["operation"].as_str() == Some("new-latex-project") {
            return self.create_latex_project(id, folder, text("target"), text("template"));
        }
        // `None` moves the item to the Trash.
        let operation = match kind {
            "entry-reveal" | "entry-copy-path" => {
                return self.entry_path(id, &folder, &path, kind == "entry-reveal")
            }
            "entry-trash" if self.confirm_trash(id, base(&path)) => None,
            "entry-mutate" => match message["operation"].as_str() {
                Some("new-file") => Some(Mutation::NewFile),
                Some("new-folder") => Some(Mutation::NewDirectory),
                Some("copy") => Some(Mutation::Copy),
                Some("move") => Some(Mutation::Move),
                _ => return,
            },
            _ => return,
        };
        let (source, target) = (text("source"), text("target"));
        let item = base(if operation.is_some() { &target } else { &path }).to_owned();
        let opens = matches!(operation, Some(Mutation::NewFile));
        let runtime = self.runtime.clone();
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let result = match operation {
                None => folder.trash(&runtime, &path).map(|()| None),
                Some(operation) => folder
                    .mutate(&runtime, operation, &source, &target)
                    .and_then(|()| match opens {
                        true => folder.path(&target).map(|path| Some(PathBuf::from(path))),
                        false => Ok(None),
                    }),
            };
            let _ = proxy.send_event(UserEvent::EntryChanged(id, item, result));
        });
    }
    /// Shows an item in the file manager, or puts its full path on the clipboard.
    fn entry_path(&self, id: TabId, folder: &WorkspaceRuntime, relative: &str, reveal: bool) {
        let path = match folder.path(relative) {
            Ok(path) => path,
            Err(error) => return self.report(id, &error.message),
        };
        if reveal {
            open_externally(Path::new(&path), true);
        } else if arboard::Clipboard::new()
            .and_then(|mut clipboard| clipboard.set_text(path))
            .is_err()
        {
            self.notice(
                id,
                &self.text("error.clipboard", "Could not write to the clipboard.", &[]),
            );
        }
    }
    /// Asks before moving an item to the Trash: a folder may hold many documents.
    fn confirm_trash(&self, id: TabId, name: &str) -> bool {
        let trash = self.text("workspace.trash", "Move to Trash", &[]);
        let dialog = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title(self.text("workspace.trashTitle", "Move %@ to Trash?", &[name]))
            .set_description(self.text(
                "workspace.trashDetail",
                "You can restore it from the Trash.",
                &[],
            ))
            .set_buttons(rfd::MessageButtons::OkCancelCustom(
                trash.clone(),
                self.text("button.cancel", "Cancel", &[]),
            ));
        let dialog = match self.tabs.get(&id) {
            Some(doc) => dialog.set_parent(doc.window.as_ref()),
            None => dialog,
        };
        matches!(dialog.show(), rfd::MessageDialogResult::Custom(label) if label == trash)
    }
    /// A sidebar file operation ended: the sidebar lists the change at once, a new file
    /// opens, and a failure says what to do in words of the item.
    pub fn entry_changed(
        &mut self,
        id: TabId,
        name: &str,
        result: Result<Option<PathBuf>, lino_protocol::WireError>,
    ) {
        if let Some(frame) = self.tabs.get(&id).map(|doc| doc.frame) {
            self.folder_changed(frame);
        }
        match result {
            Ok(Some(path)) => self.open_here(id, path),
            Ok(None) => {}
            Err(error) => {
                let message = match error.code {
                    lino_protocol::ErrorCode::Busy => self.text(
                        "navigation.closeBeforeMove",
                        "Close the affected documents before renaming, moving or deleting them. Your files have not been changed.",
                        &[],
                    ),
                    lino_protocol::ErrorCode::ChangedExternally => self.text(
                        "navigation.nameTaken",
                        "There is already an item named “%@” here. Choose another name.",
                        &[name],
                    ),
                    _ => error.message,
                };
                self.report(id, &message);
            }
        }
    }
    /// The notes that link to the tab's note, for the sidebar's "Linked from":
    /// answered with `shell.backlinks(session, links, truncated)`.
    pub fn backlinks(&mut self, id: TabId) {
        let Some(session) = self
            .tabs
            .get(&id)
            .and_then(|doc| doc.document.session.clone())
        else {
            return;
        };
        let document = self.runtime.document_path(&session).ok().flatten();
        let folder = self.notes_folder(id, &session).ok().flatten();
        let answer = move |links: Value, truncated: bool| {
            format!(
                "window.shell.backlinks({}, {links}, {truncated})",
                script_string(&session)
            )
        };
        let (Some(document), Some(folder)) = (document, folder) else {
            return self.eval(id, &answer(json!([]), false));
        };
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let (links, truncated) = folder
                .backlinks(Path::new(&document), &AtomicBool::new(false))
                .unwrap_or_default();
            let links = links
                .into_iter()
                .map(
                    |link| json!({ "path": link.path, "line": link.line, "preview": link.preview }),
                )
                .collect();
            let _ = proxy.send_event(UserEvent::Eval(id, answer(Value::Array(links), truncated)));
        });
    }
    /// Find in Folder: the lines of the folder's files that match, answered with
    /// `shell.folderResults(request, result)` from a worker thread. A newer search
    /// cancels this one, and a cancelled search is not answered.
    pub fn find_in_folder(&mut self, id: TabId, message: &Value) {
        let request = message["id"].as_u64().unwrap_or_default();
        let answer = move |value: Value| format!("window.shell?.folderResults({request}, {value})");
        let Some(folder) = self.folder(id) else {
            return self.eval(id, &answer(json!({ "error": "no-folder" })));
        };
        let options = SearchOptions {
            text: message["text"].as_str().unwrap_or_default().to_owned(),
            content: true,
            case_sensitive: message["caseSensitive"].as_bool().unwrap_or(false),
            regex: message["regex"].as_bool().unwrap_or(false),
            whole_word: message["wholeWord"].as_bool().unwrap_or(false),
            include_hidden: false,
        };
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let value = match folder.search(request, options) {
                Ok(result) if result.cancelled => return,
                Ok(result) => json!({
                    "hits": result
                        .hits
                        .into_iter()
                        .map(|hit| json!({ "path": hit.path, "line": hit.line, "preview": hit.preview }))
                        .collect::<Vec<_>>(),
                    "truncated": result.truncated,
                    "skipped": result.skipped,
                }),
                Err(error) => json!({ "error": error.message }),
            };
            let _ = proxy.send_event(UserEvent::Eval(id, answer(value)));
        });
    }
    /// Stops a Find in Folder search that is still running.
    pub fn cancel_find_in_folder(&mut self, id: TabId, request: u64) {
        if let Some(folder) = self.folder(id) {
            folder.cancel(request);
        }
    }
    /// Opens a Find in Folder result: the file, relative to the folder, at its line.
    pub fn open_hit(&mut self, id: TabId, path: &str, line: u32) {
        let Some(folder) = self.folder(id) else {
            return;
        };
        match folder.path(path) {
            Ok(path) => self.open_at(id, PathBuf::from(path), line),
            Err(error) => self.report(id, &error.message),
        }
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
            let browsing = query.trim().is_empty();
            let find = |scope: Option<&Path>| {
                let found = runtime
                    .quick_files(&query, scope, current.as_deref(), &cancelled)
                    .unwrap_or_default();
                // The recent files stay listed when the folder's could not be read.
                if cancelled.load(Ordering::Relaxed)
                    || (browsing && scope.is_some() && found.files.is_empty())
                {
                    return;
                }
                let files = serde_json::to_value(found.files).unwrap_or_default();
                let _ = proxy.send_event(UserEvent::Eval(
                    id,
                    format!("window.shell.results({request}, {files})"),
                ));
            };
            // Recent files need no look at the disk, so they don't wait for the folder's.
            if browsing {
                find(None);
            }
            if root.is_some() || !browsing {
                find(root.as_deref().map(Path::new));
            }
        });
    }
}
