//! Which paper a reading tab's PDF is, and its entry in My Library: the page sends the
//! PDF's metadata and first page, and shows what the runtime makes of them. Cite writes
//! the entry's key into the LaTeX document last shown, as the library's Cite does. A
//! paper My Library lacks is looked up at doi.org only when the reader asks, previewed
//! by the page, and added at the library's end: as an edit in its tab when it is open,
//! else to its file.
//!
//! The sidebar's Papers page lists a folder's PDFs (decision 0024). The list is read off
//! the window thread; PDFs not yet identified are handed to that page one at a time, at
//! `identify/<tab>.pdf`, for it to read as a reading tab reads its own.
use crate::{
    host::{Host, TabId},
    UserEvent,
};
use lino_protocol::{PaperFileIdentity, PaperIdentity, ReadingStatus};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, Arc},
};

/// PDFs larger than this are not read for their identifier.
const MAX_IDENTIFIED_BYTES: u64 = 128 * 1024 * 1024;

fn identifying(id: TabId) -> String {
    format!("identify/{id}.pdf")
}

impl Host {
    /// The page read its PDF's identifying text.
    pub fn identify_paper(&mut self, id: TabId, text: &str) {
        let Some(pdf) = self.tabs.get(&id).and_then(|tab| tab.reading.clone()) else {
            return;
        };
        let identity = self.runtime.identify_paper(&pdf, text);
        let json = serde_json::to_string(&identity).unwrap_or_default();
        self.shell(id, &format!("paperIdentified({json})"));
    }

    /// Looks the paper up at doi.org, off the window thread; the page previews it.
    pub fn look_up_paper(&mut self, id: TabId, identifier: String) {
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let found = lino_runtime::library::look_up(&identifier);
            let json = serde_json::to_string(&found).unwrap_or_default();
            let _ = proxy.send_event(UserEvent::Eval(
                id,
                format!("window.shell?.paperLookedUp({json})"),
            ));
        });
    }

    /// Adds a previewed entry to My Library, then the page identifies its paper again.
    pub fn add_paper(&mut self, id: TabId, entry: &str, key: &str) {
        let Some(library) = self.runtime.library_file() else {
            let notice = self.text(
                "reading.noLibrary",
                "Choose My Library first (File ▸ My Library).",
                &[],
            );
            return self.notice(id, &notice);
        };
        let (key, addition) = match self.runtime.library_addition(entry, key) {
            Ok(addition) => addition,
            Err(error) => return self.notice(id, &error.message),
        };
        let name = library
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let added = self.text("bibliography.entryAdded", "Added %@ to %@.", &[&key, &name]);
        let refused = self.text(
            "bibliography.entryRefused",
            "%@ could not be added to %@; that file can't be edited right now.",
            &[&key, &name],
        );
        let open = self
            .open_tab_of(&library)
            .and_then(|tab| Some((tab, self.tabs.get(&tab)?.document.session.clone()?)));
        let Some((tab, session)) = open else {
            let shown = match self.runtime.append_to_bibliography(&library, &addition) {
                Ok(()) => added,
                Err(error) => format!("{refused} {}", error.message),
            };
            self.notice(id, &shown);
            return self.shell(id, "identifyPaper()");
        };
        self.call(
            tab,
            "appendBibliography",
            vec![json!(session), json!(addition)],
            move |host, _, result| {
                let shown = if matches!(result, Ok(Value::Bool(true))) {
                    added
                } else {
                    refused
                };
                host.notice(id, &shown);
                host.shell(id, "identifyPaper()");
            },
        );
    }

    /// Cites the paper's My Library entry in the LaTeX document last shown.
    pub fn cite_paper(&mut self, id: TabId, key: &str) {
        let library = self.runtime.library_file();
        self.cite_from(id, key, library);
    }

    /// Routes the reading page's paper messages; true when the message was one.
    pub fn paper_message(&mut self, id: TabId, kind: &str, message: &Value) -> bool {
        let text = |name: &str| message[name].as_str().unwrap_or_default().to_owned();
        match kind {
            "paper-identity" => self.identify_paper(id, &text("text")),
            "paper-look-up" => self.look_up_paper(id, text("identifier")),
            "paper-add" => self.add_paper(id, &text("entry"), &text("key")),
            "paper-cite" => self.cite_paper(id, &text("key")),
            "paper-list" => self.list_papers(id),
            "paper-highlights" => self.list_highlights(id),
            "card-notes" => self.list_card_notes(id),
            "paper-open-page" => {
                let pdf = PathBuf::from(text("path"));
                let page = message["page"]
                    .as_u64()
                    .and_then(|page| u32::try_from(page).ok());
                if self.in_folder(id, &pdf) {
                    self.open_reading_at(pdf, false, page);
                }
            }
            "paper-read" => self.read_paper(id, PathBuf::from(text("path"))),
            "paper-read-text" => self.paper_read(id, PathBuf::from(text("path")), &text("text")),
            "papers-idle" => {
                let runtime = self.runtime.clone();
                std::thread::spawn(move || runtime.keep_papers());
            }
            "paper-open-note" => {
                let pdf = PathBuf::from(text("path"));
                if self.in_folder(id, &pdf) {
                    match lino_runtime::reading::ensure_note(&pdf) {
                        Ok(note) => self.open_here(id, note),
                        Err(error) => self.notice(id, &error.message),
                    }
                }
            }
            "paper-status" => {
                let pdf = PathBuf::from(text("path"));
                match serde_json::from_value::<Option<ReadingStatus>>(message["status"].clone()) {
                    Ok(status) if self.in_folder(id, &pdf) => {
                        let pdf = pdf.canonicalize().unwrap_or(pdf);
                        self.set_paper_status(id, pdf, status);
                    }
                    Ok(_) => {}
                    Err(error) => eprintln!("papers: {error}"),
                }
            }
            "paper-copy-key" => {
                let copied = arboard::Clipboard::new()
                    .and_then(|mut clipboard| clipboard.set_text(text("key")))
                    .is_ok();
                if !copied {
                    self.notice(
                        id,
                        &self.text("papers.copyKeyFailed", "The key could not be copied.", &[]),
                    );
                }
            }
            _ => return false,
        }
        true
    }

    /// Whether `path` is a PDF in the tab's folder: the Papers page reads and opens only
    /// those.
    fn in_folder(&self, id: TabId, path: &Path) -> bool {
        let Some(root) = self.root(id) else {
            return false;
        };
        lino_runtime::reading::readable(path)
            && path
                .canonicalize()
                .is_ok_and(|path| path.starts_with(Path::new(&root)))
    }

    /// Lists the folder's papers off the window thread; the page shows them.
    pub fn list_papers(&mut self, id: TabId) {
        let Some(folder) = self.folder(id) else {
            return self.shell(id, "paperList(null)");
        };
        let (runtime, proxy) = (self.runtime.clone(), self.proxy.clone());
        std::thread::spawn(move || {
            let list = runtime.paper_list(&folder, &AtomicBool::new(false));
            let json = match list {
                Ok(list) => serde_json::to_string(&list).unwrap_or_default(),
                Err(_) => "null".to_owned(),
            };
            let _ = proxy.send_event(UserEvent::Eval(
                id,
                format!("window.shell?.paperList({json})"),
            ));
        });
    }

    /// Gathers the highlights kept beside the folder's papers off the window thread, for
    /// the Library's Highlights view.
    pub fn list_highlights(&mut self, id: TabId) {
        let Some(folder) = self.folder(id) else {
            return self.shell(id, "highlightList(null)");
        };
        let (runtime, proxy) = (self.runtime.clone(), self.proxy.clone());
        std::thread::spawn(move || {
            let json = match runtime.highlight_list(&folder, &AtomicBool::new(false)) {
                Ok(list) => serde_json::to_string(&list).unwrap_or_default(),
                Err(_) => "null".to_owned(),
            };
            let _ = proxy.send_event(UserEvent::Eval(
                id,
                format!("window.shell?.highlightList({json})"),
            ));
        });
    }

    /// Reads the folder's notes that may hold flashcards off the window thread, for the
    /// Library's Review page, which counts their cards with the editor.
    pub fn list_card_notes(&mut self, id: TabId) {
        let Some(folder) = self.folder(id) else {
            return self.shell(id, "cardNotes(null)");
        };
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let json = match folder.card_notes(&AtomicBool::new(false)) {
                Ok(notes) => serde_json::to_string(&notes).unwrap_or_default(),
                Err(_) => "null".to_owned(),
            };
            let _ = proxy.send_event(UserEvent::Eval(
                id,
                format!("window.shell?.cardNotes({json})"),
            ));
        });
    }

    /// Opens a note from the Review page with its review started: at once when it is open
    /// already, else once its text is in the editor.
    pub fn open_review(&mut self, id: TabId, path: PathBuf) {
        if let Some(tab) = self.open_tab_of(&path) {
            self.open_here(id, path);
            return self.command(tab, "review-flashcards");
        }
        self.review_arrival = path.canonicalize().ok();
        self.open_here(id, path);
    }

    fn paper_identified(&self, id: TabId, path: &Path, identity: PaperIdentity) {
        let found = PaperFileIdentity {
            path: path.to_string_lossy().into_owned(),
            identity,
        };
        let json = serde_json::to_string(&found).unwrap_or_default();
        self.shell(id, &format!("paperFileIdentified({json})"));
    }

    /// The Papers page asks which paper `pdf` is: answered from what was remembered, or
    /// the PDF is read off the window thread and handed to the page to read its text.
    pub fn read_paper(&mut self, id: TabId, pdf: PathBuf) {
        if !self.in_folder(id, &pdf) {
            return;
        }
        let pdf = pdf.canonicalize().unwrap_or(pdf);
        if let Some(identity) = self.runtime.remembered_paper(&pdf) {
            return self.paper_identified(id, &pdf, identity);
        }
        let (runtime, proxy, pdfs) = (self.runtime.clone(), self.proxy.clone(), self.pdfs.clone());
        std::thread::spawn(move || {
            let small =
                std::fs::metadata(&pdf).is_ok_and(|meta| meta.len() <= MAX_IDENTIFIED_BYTES);
            let bytes = small
                .then(|| lino_runtime::reading::read_pdf(&pdf).ok())
                .flatten();
            let path = serde_json::to_string(&pdf.to_string_lossy()).unwrap_or_default();
            let script = match bytes {
                Some(bytes) => {
                    if let Ok(mut files) = pdfs.lock() {
                        files.insert(identifying(id), Arc::new(bytes));
                    }
                    format!(
                        "window.shell?.paperFileReady({path}, './{}')",
                        identifying(id)
                    )
                }
                // Too large, or not a PDF that can be read: remembered as naming nothing.
                None => {
                    let identity = runtime.identify_paper(&pdf, "");
                    let found = PaperFileIdentity {
                        path: pdf.to_string_lossy().into_owned(),
                        identity,
                    };
                    format!(
                        "window.shell?.paperFileIdentified({})",
                        serde_json::to_string(&found).unwrap_or_default()
                    )
                }
            };
            let _ = proxy.send_event(UserEvent::Eval(id, script));
        });
    }

    /// The page read `pdf`'s metadata and first page (empty when it could not).
    pub fn paper_read(&mut self, id: TabId, pdf: PathBuf, text: &str) {
        if let Ok(mut files) = self.pdfs.lock() {
            files.remove(&identifying(id));
        }
        if !self.in_folder(id, &pdf) {
            return;
        }
        let pdf = pdf.canonicalize().unwrap_or(pdf);
        let identity = self.runtime.identify_paper(&pdf, text);
        self.paper_identified(id, &pdf, identity);
    }
}
