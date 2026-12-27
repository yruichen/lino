//! What the Papers tab and the reader ask about the literature library (decision 0029).
//! Everything is read off the window thread. A PDF just added is handed to a Papers page,
//! one at a time at `identify/<tab>.pdf`, for it to read the metadata and first page as a
//! reading tab does; the identifier those name is then looked up. Changes to the library
//! are in `library.rs`.
use crate::{
    bibliography::CitedFrom,
    host::{Host, TabId},
    library::{describe, LibraryNews, LookUp},
    UserEvent,
};
use lino_protocol::{CardNotes, ReadingStatus};
use lino_runtime::{workspace::WorkspaceRuntime, DocumentRuntime};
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

/// The page finished with a PDF of the library, read as `text`: what it names is kept, and
/// its details are looked up.
fn finish_reading(
    runtime: &DocumentRuntime,
    look_up: LookUp,
    paper: u32,
    text: &str,
) -> LibraryNews {
    match runtime.paper_read(paper, text) {
        Ok((id, Some(identifier))) => LibraryNews::LookedUp {
            id,
            failed: describe(runtime, look_up, id, &identifier),
        },
        Ok(_) => LibraryNews::Changed,
        Err(error) => LibraryNews::Failed(error.message),
    }
}

impl Host {
    /// The page read its PDF's identifying text.
    pub fn identify_paper(&mut self, id: TabId, text: &str) {
        let Some(pdf) = self.tabs.get(&id).and_then(|tab| tab.reading.clone()) else {
            return;
        };
        let text = text.to_owned();
        self.answer(id, "paperIdentified", move |runtime, _| {
            json!(runtime.identify_paper(&pdf, &text))
        });
    }

    /// Reads something off the window thread and hands it to the page's `method`.
    fn answer(
        &self,
        id: TabId,
        method: &'static str,
        read: impl FnOnce(&DocumentRuntime, Option<&WorkspaceRuntime>) -> Value + Send + 'static,
    ) {
        let folder = self.folder(id);
        let (runtime, proxy) = (self.runtime.clone(), self.proxy.clone());
        std::thread::spawn(move || {
            let answer = read(&runtime, folder.as_deref());
            let _ = proxy.send_event(UserEvent::Eval(
                id,
                format!("window.shell?.{method}({answer})"),
            ));
        });
    }

    /// Routes the pages' questions about papers; true when the message was one.
    pub fn paper_message(&mut self, id: TabId, kind: &str, message: &Value) -> bool {
        if self.library_message(id, kind, message) {
            return true;
        }
        let text = |name: &str| message[name].as_str().unwrap_or_default().to_owned();
        let paper = message["id"]
            .as_u64()
            .and_then(|paper| u32::try_from(paper).ok())
            .unwrap_or_default();
        match kind {
            "paper-identity" => self.identify_paper(id, &text("text")),
            "paper-cite" => self.cite_from(id, &text("key"), Some(CitedFrom::Library)),
            "paper-list" => self.list_papers(),
            "paper-highlights" => self.answer(id, "highlightList", |runtime, _| {
                json!(runtime.highlight_list().ok())
            }),
            // The notes that may hold flashcards, for the Review view, which counts their
            // cards with the editor: the open folder's, and those kept with papers.
            "card-notes" => self.answer(id, "cardNotes", |runtime, folder| {
                let cancelled = AtomicBool::new(false);
                let mut all = CardNotes::default();
                let library = runtime
                    .library_folder()
                    .and_then(|library| WorkspaceRuntime::open(&library.join("Papers")).ok());
                for found in [folder, library.as_ref()].into_iter().flatten() {
                    if let Ok(found) = found.card_notes(&cancelled) {
                        all.truncated |= found.truncated;
                        for note in found.notes {
                            // The open folder may be the library itself, or around it.
                            if !all.notes.iter().any(|other| other.path == note.path) {
                                all.notes.push(note);
                            }
                        }
                    }
                }
                json!(all)
            }),
            "paper-open-page" => {
                let pdf = PathBuf::from(text("path"));
                let page = message["page"]
                    .as_u64()
                    .and_then(|page| u32::try_from(page).ok());
                if self.kept_pdf(&pdf) {
                    self.open_reading_at(pdf, false, page);
                }
            }
            "paper-read" => self.read_paper(id, paper),
            "paper-read-text" => self.paper_read(id, paper, text("text")),
            "paper-open-note" => {
                let pdf = PathBuf::from(text("path"));
                if self.kept_pdf(&pdf) {
                    match lino_runtime::reading::ensure_note(&pdf) {
                        Ok(note) => self.open_here(id, note),
                        Err(error) => self.notice(id, &error.message),
                    }
                }
            }
            "paper-reveal" => {
                let pdf = PathBuf::from(text("path"));
                if self.kept_pdf(&pdf) {
                    crate::files::open_externally(&pdf, true);
                }
            }
            // The paper's page at its publisher or arXiv, in the browser.
            "paper-web" => {
                let identifier = text("identifier");
                let page = match identifier.strip_prefix("arXiv:") {
                    Some(arxiv) => format!("https://arxiv.org/abs/{arxiv}"),
                    None => format!("https://doi.org/{identifier}"),
                };
                crate::files::open_externally(Path::new(&page), false);
            }
            "paper-status" => {
                let pdf = PathBuf::from(text("path"));
                match serde_json::from_value::<Option<ReadingStatus>>(message["status"].clone()) {
                    Ok(status) if self.kept_pdf(&pdf) => {
                        let pdf = pdf.canonicalize().unwrap_or(pdf);
                        self.set_paper_status(id, pdf, status);
                    }
                    Ok(_) => {}
                    Err(error) => eprintln!("papers: {error}"),
                }
            }
            "paper-copy-key" => self.copy_text(id, text("key")),
            "paper-copy-entry" => {
                if let Some(entry) = self.runtime.library_entry(&text("key")) {
                    self.copy_text(id, entry);
                }
            }
            _ => return false,
        }
        true
    }

    fn copy_text(&self, id: TabId, text: String) {
        let copied = arboard::Clipboard::new()
            .and_then(|mut clipboard| clipboard.set_text(text))
            .is_ok();
        if !copied {
            self.notice(
                id,
                &self.text("papers.copyKeyFailed", "The key could not be copied.", &[]),
            );
        }
    }

    /// Whether `path` is a PDF of the library: its pages open and change only those.
    fn kept_pdf(&self, path: &Path) -> bool {
        lino_runtime::reading::readable(path) && self.runtime.in_library(path)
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

    /// The Papers tab asks which paper a PDF is: it is read off the window thread and
    /// handed to the page to read its text.
    fn read_paper(&mut self, id: TabId, paper: u32) {
        let (runtime, proxy, pdfs) = (self.runtime.clone(), self.proxy.clone(), self.pdfs.clone());
        let look_up = self.finder();
        std::thread::spawn(move || {
            let bytes = runtime
                .paper_pdf(paper)
                .filter(|pdf| {
                    std::fs::metadata(pdf).is_ok_and(|meta| meta.len() <= MAX_IDENTIFIED_BYTES)
                })
                .and_then(|pdf| lino_runtime::reading::read_pdf(&pdf).ok());
            let event = match bytes {
                Some(bytes) => {
                    if let Ok(mut files) = pdfs.lock() {
                        files.insert(identifying(id), Arc::new(bytes));
                    }
                    UserEvent::Eval(
                        id,
                        format!(
                            "window.shell?.paperFileReady({paper}, './{}')",
                            identifying(id)
                        ),
                    )
                }
                // Too large, or not a PDF that can be read: remembered as naming nothing.
                None => UserEvent::Library(id, finish_reading(&runtime, look_up, paper, "")),
            };
            let _ = proxy.send_event(event);
        });
    }

    /// The page read a PDF's metadata and first page (empty when it could not).
    fn paper_read(&mut self, id: TabId, paper: u32, text: String) {
        if let Ok(mut files) = self.pdfs.lock() {
            files.remove(&identifying(id));
        }
        let look_up = self.finder();
        self.library_job(id, move |runtime| {
            finish_reading(runtime, look_up, paper, &text)
        });
    }
}
