use crate::{
    dispatch::{error, storage_error},
    DocumentRuntime,
};
use lino_adapters::workspace::{FileWorkspace, Matcher};
pub use lino_application::workspace::{
    note_key, note_stem, Backlink, Entry, Listing, Mutation, SearchOptions, SearchResult,
    NOTE_EXTENSIONS,
};
use lino_application::{
    ports::StorageError, project_templates::LatexTemplate, workspace::Workspace,
};
use lino_protocol::{CardNote, CardNotes, ErrorCode, WireError};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

/// Makes the note a `[[Name]]` link names, as an empty Markdown file under `directory`
/// (a link's folders included), and returns its path. An existing note is returned as
/// it is, never overwritten. None of the name may leave `directory`.
pub fn create_note(directory: &Path, name: &str) -> Result<std::path::PathBuf, String> {
    if note_key(name).is_none() {
        return Err("This note link has no name.".into());
    }
    let stem = note_stem(name).replace('\\', "/");
    let parts: Vec<&str> = stem
        .split('/')
        .map(str::trim)
        .filter(|part| !part.is_empty() && *part != ".")
        .collect();
    let plain = |part: &&str| {
        let mut components = Path::new(part).components();
        matches!(components.next(), Some(std::path::Component::Normal(_)))
            && components.next().is_none()
            && !part.contains(':')
    };
    if !parts.iter().all(plain) {
        return Err(format!("“{name}” can't be used as a file name."));
    }
    let mut path = directory.to_path_buf();
    for part in &parts {
        path.push(part);
    }
    path.set_file_name(format!("{}.md", parts.last().copied().unwrap_or_default()));
    if let Some(existing) = NOTE_EXTENSIONS
        .iter()
        .map(|extension| path.with_extension(extension))
        .find(|candidate| candidate.is_file())
    {
        return Ok(existing);
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(_) => Ok(path),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(path),
        Err(error) => Err(error.to_string()),
    }
}

pub struct WorkspaceRuntime {
    files: Arc<FileWorkspace>,
    workspace: Workspace,
    query: Mutex<QueryState>,
    watcher: Mutex<Option<lino_adapters::watcher::DirectoryWatch>>,
}
#[derive(Default)]
struct QueryState {
    last_id: u64,
    cancelled_through: u64,
    active: Option<(u64, Arc<AtomicBool>)>,
}
impl WorkspaceRuntime {
    pub fn open(path: &Path) -> Result<Self, WireError> {
        let files = Arc::new(FileWorkspace::open(path).map_err(storage_error)?);
        Ok(Self {
            workspace: Workspace::new(files.clone()),
            files,
            query: Mutex::default(),
            watcher: Mutex::default(),
        })
    }
    pub fn root(&self) -> String {
        self.files.root().to_string_lossy().into_owned()
    }
    pub fn watch(&self, changed: Arc<dyn Fn() + Send + Sync>) -> Result<(), WireError> {
        let watcher = lino_adapters::watcher::DirectoryWatch::new(self.files.root(), changed)
            .map_err(storage_error)?;
        let previous = self
            .watcher
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "Watcher lock poisoned", false))?
            .replace(watcher);
        drop(previous);
        Ok(())
    }
    pub fn unwatch(&self) {
        let previous = self
            .watcher
            .lock()
            .ok()
            .and_then(|mut watcher| watcher.take());
        drop(previous);
    }
    pub fn list(&self, path: &str, hidden: bool) -> Result<Listing, WireError> {
        self.acknowledge_changes();
        self.workspace.list(path, hidden).map_err(storage_error)
    }
    /// The PDFs under the root, and whether some were left out (see `Workspace::pdfs`).
    pub fn pdfs(&self, cancelled: &AtomicBool) -> Result<(Vec<Entry>, bool), WireError> {
        self.workspace.pdfs(cancelled).map_err(storage_error)
    }
    /// The absolute path of the note a note link names (see `Workspace::find_note`).
    pub fn find_note(&self, name: &str) -> Result<Option<String>, WireError> {
        let found = self
            .workspace
            .find_note(name, &AtomicBool::new(false))
            .map_err(storage_error)?;
        found.map(|relative| self.path(&relative)).transpose()
    }
    /// Every Markdown note in the folder, for a note link's suggestions (see
    /// `Workspace::notes`), and whether some were left out.
    pub fn notes(&self) -> Result<(Vec<String>, bool), WireError> {
        self.workspace
            .notes(&AtomicBool::new(false))
            .map_err(storage_error)
    }
    /// The notes in the folder that may hold flashcards, with their text, for the
    /// Library's Review page (see `Workspace::card_notes`).
    pub fn card_notes(&self, cancelled: &AtomicBool) -> Result<CardNotes, WireError> {
        let (found, truncated) = self
            .workspace
            .card_notes(cancelled)
            .map_err(storage_error)?;
        let notes = found
            .into_iter()
            .filter_map(|(relative, text)| {
                Some(CardNote {
                    path: self.path(&relative).ok()?,
                    name: relative
                        .rsplit_once('/')
                        .map_or(relative.as_str(), |(_, name)| name)
                        .to_owned(),
                    relative,
                    text,
                })
            })
            .collect();
        Ok(CardNotes { notes, truncated })
    }
    /// The notes in the folder that link to the note at `document` (an absolute path),
    /// with absolute paths (see `Workspace::backlinks`), and whether some were left out.
    /// Nothing when the document is outside the folder.
    pub fn backlinks(
        &self,
        document: &Path,
        cancelled: &AtomicBool,
    ) -> Result<(Vec<Backlink>, bool), WireError> {
        let root = self.files.root();
        let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
        let document = document
            .canonicalize()
            .unwrap_or_else(|_| document.to_path_buf());
        let Ok(relative) = document.strip_prefix(&root) else {
            return Ok((Vec::new(), false));
        };
        let relative = relative
            .components()
            .map(|part| part.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        let (links, truncated) = self
            .workspace
            .backlinks(&relative, cancelled)
            .map_err(storage_error)?;
        let links = links
            .into_iter()
            .filter_map(|link| {
                Some(Backlink {
                    path: self.path(&link.path).ok()?,
                    ..link
                })
            })
            .collect();
        Ok((links, truncated))
    }
    pub fn path(&self, relative: &str) -> Result<String, WireError> {
        Ok(self
            .files
            .resolve(relative, false)
            .map_err(storage_error)?
            .to_string_lossy()
            .into_owned())
    }
    pub fn cancel(&self, id: u64) {
        if let Ok(mut query) = self.query.lock() {
            query.cancelled_through = query.cancelled_through.max(id);
            if query
                .active
                .as_ref()
                .is_some_and(|(current, _)| *current <= id)
            {
                if let Some((_, token)) = query.active.take() {
                    token.store(true, Ordering::Relaxed);
                }
            }
        }
    }
    pub fn search(&self, id: u64, options: SearchOptions) -> Result<SearchResult, WireError> {
        self.acknowledge_changes();
        let token = Arc::new(AtomicBool::new(false));
        {
            let mut query = self
                .query
                .lock()
                .map_err(|_| error(ErrorCode::Internal, "Query lock poisoned", false))?;
            if id <= query.last_id || id <= query.cancelled_through {
                return Ok(SearchResult {
                    hits: Vec::new(),
                    truncated: false,
                    skipped: 0,
                    cancelled: true,
                });
            }
            query.last_id = id;
            if let Some((_, previous)) = query.active.replace((id, token.clone())) {
                previous.store(true, Ordering::Relaxed);
            }
        }
        let mut result = Matcher::compile(&options)
            .map_err(storage_error)
            .and_then(|matcher| {
                self.workspace
                    .search(&options, &matcher, &token)
                    .map_err(storage_error)
            });
        if let Ok(mut query) = self.query.lock() {
            let superseded = query.last_id != id || query.cancelled_through >= id;
            if query
                .active
                .as_ref()
                .is_some_and(|(current, _)| *current == id)
            {
                query.active.take();
            }
            if superseded {
                if let Ok(value) = &mut result {
                    value.hits.clear();
                    value.truncated = false;
                    value.cancelled = true;
                }
            }
        }
        result
    }
    pub fn acknowledge_changes(&self) {
        if let Ok(watcher) = self.watcher.lock() {
            if let Some(watcher) = watcher.as_ref() {
                watcher.acknowledge();
            }
        }
    }
    pub fn mutate(
        &self,
        docs: &DocumentRuntime,
        operation: Mutation,
        source: &str,
        target: &str,
    ) -> Result<(), WireError> {
        let from = if source.is_empty() {
            None
        } else {
            Some(self.files.resolve(source, false).map_err(storage_error)?)
        };
        // Keep file registration and mutation mutually exclusive. File operations
        // are bounded; no UI thread executes this method.
        let _gate = docs
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        self.require_unused(
            docs,
            &self.files.resolve(target, true).map_err(storage_error)?,
        )?;
        if matches!(operation, Mutation::Move) {
            if let Some(path) = &from {
                self.require_unused(docs, path)?;
            }
        }
        self.workspace
            .mutate(operation, source, target)
            .map_err(storage_error)
    }
    /// Makes a new LaTeX project in the folder `target` from `template`, titled with the
    /// folder's name, and returns its main file's path from the root.
    pub fn new_latex_project(
        &self,
        docs: &DocumentRuntime,
        target: &str,
        template: &str,
    ) -> Result<String, WireError> {
        let template = LatexTemplate::parse(template).ok_or_else(|| {
            error(
                ErrorCode::UnsupportedOperation,
                "Unknown project template",
                false,
            )
        })?;
        let title = target.rsplit('/').next().unwrap_or(target);
        let files: Vec<(String, Vec<u8>)> = template
            .files(title)
            .into_iter()
            .map(|(path, text)| (path, text.into_bytes()))
            .collect();
        let _gate = docs
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        self.files
            .create_tree(target, &files)
            .map_err(storage_error)?;
        Ok(format!("{}/main.tex", target.trim_end_matches('/')))
    }
    pub fn trash(&self, docs: &DocumentRuntime, relative: &str) -> Result<(), WireError> {
        if relative.is_empty() {
            return Err(storage_error(StorageError::Denied));
        }
        let path = self.files.resolve(relative, false).map_err(storage_error)?;
        let _gate = docs
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        self.require_unused(docs, &path)?;
        lino_adapters::workspace::trash_path(&path).map_err(storage_error)
    }
    pub fn transfer(
        &self,
        docs: &DocumentRuntime,
        source: &Path,
        target: &str,
        copy: bool,
    ) -> Result<(), WireError> {
        let source = lino_adapters::workspace::navigation_path(source).map_err(storage_error)?;
        let destination = self.files.resolve(target, true).map_err(storage_error)?;
        let _gate = docs
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        self.require_unused(docs, &destination)?;
        if !copy {
            self.require_unused(docs, &source)?;
        }
        self.files
            .transfer_from(&source, target, copy)
            .map_err(storage_error)
    }
    fn require_unused(&self, docs: &DocumentRuntime, path: &Path) -> Result<(), WireError> {
        if docs
            .resources
            .is_registered_below(path)
            .map_err(storage_error)?
        {
            return Err(error(
                ErrorCode::Busy,
                "Close documents inside the selected path before moving or deleting it.",
                false,
            ));
        }
        Ok(())
    }
}
