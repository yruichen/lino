//! PDFs read in a tab of their own. The tab's page draws the PDF with PDF.js; the host
//! reads the file on a worker thread, serves it to that page only, and keeps the reader's
//! place and bookmarks beside the PDF through the runtime. A reading tab has no editor
//! document, so document commands such as Save, Export and formatting do nothing there.
use crate::{
    host::{script_string, Host, Initial, Placement, TabId},
    UserEvent,
};
use lino_protocol::{OpenedReading, ReadingState, ReadingStatus};
use lino_runtime::reading;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

/// The latest state asked to be kept for each PDF, and a gate that lets one write run at
/// a time; a write that is no longer the latest is skipped.
#[derive(Clone, Default)]
pub struct ReadingWrites {
    latest: Arc<Mutex<HashMap<PathBuf, u64>>>,
    gate: Arc<Mutex<()>>,
}

impl ReadingWrites {
    /// Runs `work` while nothing is being written beside a PDF, so a copy made of one takes
    /// its highlights whole, and one being removed is not written to.
    pub fn between_writes<T>(&self, work: impl FnOnce() -> T) -> T {
        let _gate = self
            .gate
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        work()
    }
    /// What is still to be written beside `pdf` is dropped: it is being removed.
    pub fn forget(&self, pdf: &Path) {
        if let Ok(mut latest) = self.latest.lock() {
            latest.remove(pdf);
        }
    }
}

/// Where a tab's PDF is served beside its page.
pub fn served(id: TabId) -> String {
    format!("reading/{id}.pdf")
}

impl Host {
    /// The tab reading `path`, if one is.
    pub fn reading_tab_of(&self, path: &Path) -> Option<TabId> {
        let path = path.canonicalize().ok()?;
        self.tabs
            .iter()
            .find(|(_, tab)| tab.reading.as_deref() == Some(path.as_path()))
            .map(|(id, _)| *id)
    }
    /// A PDF opens in a tab of its own, or shows the tab already reading it.
    pub fn open_reading(&mut self, path: PathBuf, own_window: bool) {
        self.open_reading_at(path, own_window, None)
    }
    /// As [`Self::open_reading`], at `page` (from 1) when a link names one.
    pub fn open_reading_at(&mut self, path: PathBuf, own_window: bool, page: Option<u32>) {
        if let Some(id) = self.reading_tab_of(&path) {
            if let Some(tab) = self.tabs.get(&id) {
                self.bring_forward(&tab.window);
            }
            self.select_tab(id);
            if let Some(page) = page {
                self.shell(id, &format!("goToPage({})", page.saturating_sub(1)));
            }
            return;
        }
        if let (Some(page), Ok(canonical)) = (page, path.canonicalize()) {
            self.reading_jumps.insert(canonical, page);
        }
        let placement = if own_window {
            Placement::Window
        } else {
            Placement::Tab
        };
        self.pending.push((placement, Initial::Open(path)));
    }
    /// The tab was created for a PDF: name it, then read the file and its state off the
    /// main thread.
    pub fn begin_reading(&mut self, id: TabId, path: PathBuf) {
        let path = path.canonicalize().unwrap_or(path);
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let Some(tab) = self.tabs.get_mut(&id) else {
            return;
        };
        tab.reading = Some(path.clone());
        tab.document.label = Some(name.clone());
        tab.document.has_file = true;
        let frame = tab.frame;
        self.push_tabs(frame);
        self.fit_menus();
        let page = self.reading_jumps.remove(&path);
        let note = reading::note_file(&path)
            .and_then(|note| Some(note.file_name()?.to_string_lossy().into_owned()))
            .unwrap_or_default();
        let (proxy, pdfs) = (self.proxy.clone(), self.pdfs.clone());
        std::thread::spawn(move || {
            let opened = reading::read_pdf(&path).map(|bytes| {
                if let Ok(mut files) = pdfs.lock() {
                    files.insert(served(id), Arc::new(bytes));
                }
                let (state, problem) = reading::load_reading_state(&path);
                OpenedReading {
                    url: format!("./{}", served(id)),
                    name,
                    state,
                    problem,
                    note,
                    page,
                }
            });
            let _ = proxy.send_event(UserEvent::Reading(
                id,
                opened.map_err(|failure| failure.message),
                path,
            ));
        });
    }
    /// The PDF was read: the page shows it, and reports once its first pages have drawn.
    pub fn reading_loaded(
        &mut self,
        id: TabId,
        opened: Result<OpenedReading, String>,
        path: PathBuf,
    ) {
        if !self.tabs.contains_key(&id) {
            return self.end_reading(id);
        }
        self.mark("reading-loaded");
        match opened {
            Ok(opened) => {
                let _ = self.runtime.note_navigation_file(&path);
                self.refresh_recent();
                let json = serde_json::to_string(&opened).unwrap_or_default();
                self.shell(id, &format!("openReading({json})"));
            }
            Err(message) => {
                self.shell(id, &format!("readingFailed({})", script_string(&message)));
            }
        }
        // PDF pages draw on animation frames, which WebKit holds back in a page out of view,
        // so a new reading tab comes into view now (if it is still the chosen tab) rather
        // than once its pages have drawn; it is swapped in once its page has painted.
        if let Some(tab) = self.tabs.get_mut(&id) {
            if std::mem::take(&mut tab.reveal) {
                self.bring_into_view(id);
            }
        }
    }
    /// The reading tab shows its PDF, or why it cannot: it comes into view as a new
    /// document does, and a new window appears whole.
    pub fn reading_shown(&mut self, id: TabId) {
        if self.tabs.get(&id).is_none_or(|tab| tab.reading.is_none()) {
            return;
        }
        self.mark("editable");
        self.first_document_attached(id);
        self.focus_editor(id);
        self.first_document_shown(id);
        // A paper with a note reads with it beside.
        self.attach_note(id, false);
    }
    /// The page moved or marked something: keep it beside the PDF, latest first.
    pub fn save_reading(&mut self, id: TabId, value: &Value) {
        let Some(path) = self.tabs.get(&id).and_then(|tab| tab.reading.clone()) else {
            return;
        };
        let state: ReadingState = match serde_json::from_value(value.clone()) {
            Ok(state) => state,
            Err(error) => return eprintln!("reading: {error}"),
        };
        self.next_reading_write += 1;
        let generation = self.next_reading_write;
        let writes = self.reading_writes.clone();
        if let Ok(mut latest) = writes.latest.lock() {
            latest.insert(path.clone(), generation);
        }
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let Ok(_gate) = writes.gate.lock() else {
                return;
            };
            let current = writes
                .latest
                .lock()
                .is_ok_and(|latest| latest.get(&path) == Some(&generation));
            if !current {
                return;
            }
            let script = match reading::save_reading_state(&path, state) {
                Ok(()) => "window.shell?.readingKept()".to_owned(),
                Err(error) => format!(
                    "window.shell?.readingNotKept({})",
                    script_string(&error.message)
                ),
            };
            let _ = proxy.send_event(UserEvent::Eval(id, script));
        });
    }
    /// Puts a paper from the Library on the reading list, marks it finished, or takes
    /// it off. The page shows the change at once. The tab reading that PDF takes it, so its
    /// next write keeps it; otherwise the file beside the PDF is changed here, in turn with
    /// the readers' writes, and the page lists the folder again if that fails.
    pub fn set_paper_status(&mut self, id: TabId, path: PathBuf, status: Option<ReadingStatus>) {
        if let Some(reader) = self.reading_tab_of(&path) {
            let value = serde_json::to_string(&status).unwrap_or_else(|_| "null".into());
            return self.shell(reader, &format!("setReadingStatus({value})"));
        }
        let writes = self.reading_writes.clone();
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let result = match writes.gate.lock() {
                Ok(_gate) => reading::set_reading_status(&path, status),
                Err(_) => return,
            };
            if let Err(error) = result {
                let notice = json!({ "notice": error.message });
                let script =
                    format!("window.shell?.update({notice}); window.shell?.paperStatusFailed()");
                let _ = proxy.send_event(UserEvent::Eval(id, script));
            }
        });
    }
    /// Text highlighted on `page` (from 1) goes into the paper's note as a quote linking
    /// back to the page. An open note takes it as an edit in its own tab, to save or undo
    /// there; otherwise it is added to the file, which is made when there is none.
    pub fn quote_in_note(&mut self, id: TabId, text: &str, page: u32) {
        let Some(pdf) = self.tabs.get(&id).and_then(|tab| tab.reading.clone()) else {
            return;
        };
        let note = match reading::ensure_note(&pdf) {
            Ok(note) => note,
            Err(error) => return self.notice(id, &error.message),
        };
        let pdf_name = pdf
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let note_name = note
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let block = reading::quote(text, &pdf_name, page);
        let quoted = self.text("reading.quoted", "Quoted in %@.", &[&note_name]);
        let refused = self.text(
            "reading.quoteRefused",
            "The quote could not be added to %@; it can't be edited right now.",
            &[&note_name],
        );
        let open = self
            .open_tab_of(&note)
            .and_then(|tab| Some((tab, self.tabs.get(&tab)?.document.session.clone()?)));
        let Some((tab, session)) = open else {
            let shown = match self.runtime.append_to_note(&note, &block) {
                Ok(()) => quoted,
                Err(error) => format!("{refused} {}", error.message),
            };
            self.notice(id, &shown);
            // The note comes beside the PDF, showing the quote just added.
            return self.attach_note(id, false);
        };
        self.call(
            tab,
            "appendNote",
            vec![json!(session), json!(block)],
            move |host, _, result| {
                let shown = if matches!(result, Ok(Value::Bool(true))) {
                    quoted
                } else {
                    refused
                };
                host.notice(id, &shown);
            },
        );
    }
    /// Whether the reading tab holds its paper's note, beside the PDF.
    pub fn note_attached(&self, id: TabId) -> bool {
        self.tabs
            .get(&id)
            .is_some_and(|tab| tab.reading.is_some() && tab.document.session.is_some())
    }
    /// Whether the note beside the PDF is in view, so document commands act on it.
    pub fn note_shown(&self, id: TabId) -> bool {
        self.note_attached(id) && !self.notes_hidden.contains(&id)
    }
    /// The Note button: shows or hides the note beside the PDF, attaching it (and making
    /// it, when there is none) the first time.
    pub fn toggle_note(&mut self, id: TabId) {
        if self.note_attached(id) {
            return self.shell(id, "toggleNote()");
        }
        self.attach_note(id, true);
    }
    /// The page shows or hides its note.
    pub fn note_visibility(&mut self, id: TabId, shown: bool) {
        if shown {
            self.notes_hidden.remove(&id);
        } else {
            self.notes_hidden.insert(id);
        }
        if self.active == Some(id) {
            self.fit_menus();
        }
    }
    /// Opens the paper's note in the reading tab's own editor, beside the PDF. With
    /// `create`, a missing note is made first; otherwise only an existing one is opened.
    /// A note open in another tab stays there.
    pub fn attach_note(&mut self, id: TabId, create: bool) {
        let Some(pdf) = self.tabs.get(&id).and_then(|tab| tab.reading.clone()) else {
            return;
        };
        if self.note_attached(id) || self.notes_attaching.contains(&id) {
            return;
        }
        let note = if create {
            match reading::ensure_note(&pdf) {
                Ok(note) => note,
                Err(error) => return self.notice(id, &error.message),
            }
        } else {
            match reading::note_file(&pdf).filter(|note| note.is_file()) {
                Some(note) => note,
                None => return,
            }
        };
        if let Some(other) = self.open_tab_of(&note).filter(|other| *other != id) {
            if create {
                let name = note
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let notice = self.text(
                    "reading.noteElsewhere",
                    "%@ is open in another tab; close it there to keep it beside the PDF.",
                    &[&name],
                );
                self.notice(id, &notice);
                self.select_tab(other);
            }
            return;
        }
        let opened = self
            .runtime
            .open_file(&note, None)
            .map_err(|error| error.message)
            .and_then(|opened| serde_json::to_string(&opened).map_err(|error| error.to_string()));
        let json = match opened {
            Ok(json) => json,
            Err(error) => return self.notice(id, &error),
        };
        self.notes_attaching.insert(id);
        self.notes_hidden.remove(&id);
        let key = self.view_key(&json);
        self.call(
            id,
            "attachDocument",
            vec![json!(json), key],
            move |host, id, result| {
                host.notes_attaching.remove(&id);
                if let Err(error) = result {
                    return host.notice(id, &error);
                }
                host.shell(id, "noteAttached()");
                if host.active == Some(id) {
                    host.fit_menus();
                }
            },
        );
    }
    /// A closed reading tab no longer serves its PDF.
    pub fn end_reading(&mut self, id: TabId) {
        if let Ok(mut files) = self.pdfs.lock() {
            files.remove(&served(id));
        }
        self.notes_hidden.remove(&id);
        self.notes_attaching.remove(&id);
    }
    /// Menu commands in a reading tab: zoom and Find act on the pane with the keyboard,
    /// so Find searches the PDF unless the keyboard is in the note. With the note in view,
    /// other document commands act on the note; otherwise those that edit, save or export
    /// do nothing. True when the command was handled here.
    pub fn reading_menu(&self, id: TabId, menu: &str) -> bool {
        if self.tabs.get(&id).is_none_or(|tab| tab.reading.is_none()) {
            return false;
        }
        match menu {
            "zoom-in" | "zoom-out" | "zoom-reset" | "find" => {
                self.shell(id, &format!("readingCommand({})", script_string(menu)));
                true
            }
            // A LaTeX build has nothing to do with a note.
            "compile" => true,
            // ⌘D marks the page being read; the page tells it from the note's cursors.
            "editor:select-next-occurrence" => false,
            _ if self.note_shown(id) => false,
            "save" | "save-as" | "reload" | "export-html" | "export-docx" | "export-epub"
            | "export-pdf" | "export-latex" | "export-slides" | "print" | "toggle-source" => true,
            _ => menu.starts_with(crate::menus::EDITOR_PREFIX),
        }
    }
}
