//! The literature library's changes (decision 0029): PDFs and `.bib` files come in, papers
//! are looked up, edited, collected and removed. Edits are kept at once; copying files and
//! going online happen off the window thread and report back with [`LibraryNews`]. After
//! each change every Papers tab gets the new list, and open documents are offered what
//! they can now cite.
//!
//! Adding a paper looks its details up at doi.org by the identifier its PDF names, as
//! reference managers do; nothing else about it is sent.
use crate::{
    host::{Host, TabId},
    UserEvent,
};
use lino_protocol::{EntryLookup, LookupFailure};
use lino_runtime::{
    literature::{Detail, Refusal},
    workspace::WorkspaceRuntime,
    DocumentRuntime,
};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};

/// Where a library is made: a folder in the user's documents, or in the data of an
/// isolated run. A development build keeps its own, as it does its other data.
pub fn usual_library(isolated: Option<&Path>) -> Option<PathBuf> {
    let name = match option_env!("LINO_RELEASE") {
        Some(_) => "Lino",
        None => "Lino Dev",
    };
    match isolated {
        Some(data) => Some(data.join("Library")),
        None => Some(dirs::document_dir()?.join(name).join("Library")),
    }
}

/// What work on the library came to, for the window thread to tell.
pub enum LibraryNews {
    /// PDFs were copied in: how many are new, how many it had, and the first that could
    /// not be added with why.
    Added {
        added: usize,
        present: usize,
        failed: Option<(String, String)>,
        show: Option<u32>,
    },
    /// The reading tab's PDF is in the library, where its copy is; `present` when the
    /// library had it before.
    Taken {
        copy: Option<PathBuf>,
        present: bool,
        failed: Option<LookupFailure>,
    },
    /// A paper was looked up by its identifier, and added if the library lacked it.
    Found {
        id: u32,
        present: bool,
    },
    Imported {
        name: String,
        added: usize,
        present: usize,
    },
    /// A paper's details were looked up, or why they could not be.
    LookedUp {
        id: u32,
        failed: Option<LookupFailure>,
    },
    NotFound(LookupFailure),
    Changed,
    Failed(String),
}

/// Listings of the library, one at a time; one that is no longer the latest asked for when
/// its turn comes is skipped, so a run of additions lists the library a few times.
#[derive(Default)]
pub struct PaperLists {
    latest: Arc<AtomicU64>,
    gate: Arc<Mutex<()>>,
    /// Papers changed since documents and readers were last told.
    moved_on: bool,
}

/// Finds an identifier's entry: online, or in the fixtures of an automated run.
pub type LookUp = fn(&str) -> EntryLookup;

/// Looks up what `identifier` names and fills in the paper's details.
pub fn describe(
    runtime: &DocumentRuntime,
    look_up: LookUp,
    id: u32,
    identifier: &str,
) -> Option<LookupFailure> {
    match look_up(identifier) {
        EntryLookup::Found { text, .. } => {
            let _ = runtime.describe_paper(id, &text);
            None
        }
        EntryLookup::Failed { reason } => Some(reason),
    }
}

fn extension(path: &Path, wanted: &str) -> bool {
    path.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case(wanted))
}

fn base(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

impl Host {
    pub fn finder(&self) -> LookUp {
        if self.options.verifying {
            crate::verification::look_up_fixture
        } else {
            lino_runtime::library::look_up
        }
    }

    /// Work on the library off the window thread.
    pub fn library_job(
        &self,
        id: TabId,
        work: impl FnOnce(&DocumentRuntime) -> LibraryNews + Send + 'static,
    ) {
        let (runtime, proxy) = (self.runtime.clone(), self.proxy.clone());
        std::thread::spawn(move || {
            let news = work(&runtime);
            let _ = proxy.send_event(UserEvent::Library(id, news));
        });
    }

    pub fn library_news(&mut self, id: TabId, news: LibraryNews) {
        let mut show = None;
        let mut said = None;
        match news {
            LibraryNews::Added {
                added,
                present,
                failed,
                show: first,
            } => {
                show = first;
                said = failed.map_or_else(
                    || {
                        let had = present > 0 && added == 0;
                        had.then(|| {
                            self.text("library.alreadyThere", "Already in your library.", &[])
                        })
                    },
                    |(name, why)| {
                        Some(self.text(
                            "library.notAdded",
                            "%@ could not be added: %@",
                            &[&name, &why],
                        ))
                    },
                );
            }
            LibraryNews::Taken {
                copy,
                present,
                failed,
            } => {
                said = Some(match failed {
                    _ if present => {
                        self.text("library.alreadyThere", "Already in your library.", &[])
                    }
                    None => self.text(
                        "library.taken",
                        "Added to your library. You are now reading the library’s copy.",
                        &[],
                    ),
                    Some(_) => self.text(
                        "library.takenBare",
                        "Added to your library, but its details could not be looked up.",
                        &[],
                    ),
                });
                if let Some(copy) = copy {
                    self.read_copy(id, copy, present);
                }
            }
            LibraryNews::Found { id: paper, present } => {
                show = Some(paper);
                said = present
                    .then(|| self.text("library.alreadyThere", "Already in your library.", &[]));
            }
            LibraryNews::Imported {
                name,
                added,
                present,
            } => {
                said = Some(self.text(
                    "library.imported",
                    "%@: %@ added, %@ already in your library.",
                    &[&name, &added.to_string(), &present.to_string()],
                ));
            }
            LibraryNews::LookedUp { id: paper, failed } => {
                let failed = serde_json::to_string(&failed).unwrap_or_default();
                for library in self.library_tabs() {
                    self.shell(library, &format!("paperLookedUpAs({paper}, {failed})"));
                }
            }
            LibraryNews::NotFound(reason) => {
                let reason = serde_json::to_string(&reason).unwrap_or_default();
                return self.shell(id, &format!("paperNotFound({reason})"));
            }
            LibraryNews::Changed => {}
            LibraryNews::Failed(message) => said = Some(message),
        }
        // The tab it came from may be closed by now; its window's shown tab tells it then.
        if let Some(said) = said {
            let teller = self.tabs.contains_key(&id).then_some(id).or(self.active);
            if let Some(teller) = teller {
                self.notice(teller, &said);
            }
        }
        if let Some(show) = show {
            self.shell(id, &format!("showPaper({show})"));
        }
        self.library_changed();
    }

    /// The reader goes on in the library's copy, so what is highlighted from now on is kept
    /// in the library. A copy just made is the same page for page: the tab stays as it is
    /// and keeps its marks there. One the library had before has marks of its own, and a
    /// note open beside the original belongs to it: then the copy opens in its own tab.
    fn read_copy(&mut self, id: TabId, copy: PathBuf, present: bool) {
        let open = self.reading_tab_of(&copy).is_some();
        let Some(tab) = self.tabs.get_mut(&id) else {
            return;
        };
        if tab.reading.as_deref() == Some(copy.as_path()) {
            return;
        }
        let alone = tab.document.session.is_none();
        if alone && !present && !open {
            tab.document.label = Some(base(&copy));
            tab.reading = Some(copy.clone());
            let frame = tab.frame;
            self.push_tabs(frame);
            self.push_folders(id);
            let _ = self.runtime.note_navigation_file(&copy);
            self.refresh_recent();
            return self.shell(id, "readingMoved()");
        }
        self.open_reading(copy, false);
        if alone {
            self.close_tab(id);
        }
    }

    /// The library changed: every Papers tab lists it again, readers find their paper
    /// again, and LaTeX projects what they can cite.
    pub fn library_changed(&mut self) {
        self.paper_lists.moved_on = true;
        self.list_papers();
    }

    /// Lists the library for every Papers tab.
    pub fn list_papers(&mut self) {
        let turn = self.paper_lists.latest.fetch_add(1, Ordering::SeqCst) + 1;
        if self.library_tabs().next().is_none() {
            return self.library_moved_on();
        }
        let (latest, gate) = (
            self.paper_lists.latest.clone(),
            self.paper_lists.gate.clone(),
        );
        let (runtime, proxy) = (self.runtime.clone(), self.proxy.clone());
        std::thread::spawn(move || {
            let Ok(_gate) = gate.lock() else {
                return;
            };
            if latest.load(Ordering::SeqCst) == turn {
                let list = json!(runtime.paper_list()).to_string();
                let _ = proxy.send_event(UserEvent::PapersListed(list));
            }
        });
    }

    pub fn papers_listed(&mut self, list: &str) {
        for library in self.library_tabs() {
            self.shell(library, &format!("paperList({list})"));
        }
        self.library_moved_on();
    }

    fn library_moved_on(&mut self) {
        if !std::mem::take(&mut self.paper_lists.moved_on) {
            return;
        }
        self.tell_library_place();
        let tabs: Vec<TabId> = self.tabs.keys().copied().collect();
        for tab in tabs {
            if self.tabs[&tab].reading.is_some() {
                self.shell(tab, "identifyPaper()");
            } else if self.tabs[&tab].document.latex {
                self.read_project(tab);
            }
        }
    }

    /// Copies PDFs in, into `collection` too when one is open.
    pub fn add_papers(&mut self, id: TabId, pdfs: Vec<PathBuf>, collection: Option<u32>) {
        if pdfs.is_empty() {
            return;
        }
        let gate = self.reading_writes.clone();
        self.library_job(id, move |runtime| {
            let (mut added, mut present, mut failed, mut show) = (0, 0, None, None);
            for pdf in pdfs {
                match gate.between_writes(|| runtime.add_pdf(&pdf)) {
                    Ok(paper) => {
                        if let Some(collection) = collection {
                            let _ = runtime.place_paper(paper.id, collection, true);
                        }
                        *(if paper.present {
                            &mut present
                        } else {
                            &mut added
                        }) += 1;
                        show = show.or(Some(paper.id));
                    }
                    Err(error) => {
                        failed.get_or_insert((base(&pdf), error.message));
                    }
                }
            }
            LibraryNews::Added {
                added,
                present,
                failed,
                show,
            }
        });
    }

    /// Takes the PDFs and `.bib` files dropped on the Papers tab, and gives back the rest.
    pub fn drop_on_library(&mut self, id: TabId, paths: Vec<PathBuf>) -> Vec<PathBuf> {
        let (pdfs, rest): (Vec<_>, Vec<_>) = paths
            .into_iter()
            .partition(|path| lino_runtime::reading::readable(path));
        let (bibs, rest): (Vec<_>, Vec<_>) =
            rest.into_iter().partition(|path| extension(path, "bib"));
        let collection = self.tabs.get(&id).and_then(|tab| tab.collection);
        self.add_papers(id, pdfs, collection);
        for bib in bibs {
            self.import_papers(id, bib);
        }
        rest
    }

    fn import_papers(&mut self, id: TabId, bib: PathBuf) {
        self.library_job(id, move |runtime| match runtime.import_bibliography(&bib) {
            Ok((added, present)) => LibraryNews::Imported {
                name: base(&bib),
                added,
                present,
            },
            Err(error) => LibraryNews::Failed(error.message),
        });
    }

    /// Adds the reading tab's own PDF, which its page read as `text`.
    pub fn add_read_paper(&mut self, id: TabId, text: String) {
        let Some(pdf) = self.tabs.get(&id).and_then(|tab| tab.reading.clone()) else {
            return;
        };
        let (gate, look_up) = (self.reading_writes.clone(), self.finder());
        self.library_job(id, move |runtime| {
            let done = gate
                .between_writes(|| runtime.add_pdf(&pdf))
                .and_then(|added| Ok((added, runtime.paper_read(added.id, &text)?)));
            match done {
                Ok((added, (paper, identifier))) => LibraryNews::Taken {
                    failed: identifier.and_then(|name| describe(runtime, look_up, paper, &name)),
                    copy: runtime.paper_pdf(paper),
                    present: added.present,
                },
                Err(error) => LibraryNews::Failed(error.message),
            }
        });
    }

    fn dialog(&self, id: TabId) -> rfd::FileDialog {
        let dialog = rfd::FileDialog::new();
        match self.tabs.get(&id) {
            Some(tab) => dialog.set_parent(tab.window.as_ref()),
            None => dialog,
        }
    }

    /// Shows why an edit was not kept. The page then lists the paper as it is.
    fn refuse(&self, id: TabId, refusal: Refusal, value: &str) {
        let said = match refusal {
            Refusal::Gone => return,
            Refusal::KeyTaken => self.text(
                "library.keyTaken",
                "Another paper already has the key %@.",
                &[value],
            ),
            Refusal::KeyUnusable => self.text(
                "library.keyUnusable",
                "A key can’t be empty or contain spaces, commas or braces.",
                &[],
            ),
            Refusal::NotAnIdentifier => self.text(
                "reading.lookupNotIdentifier",
                "This is not a DOI or arXiv identifier.",
                &[],
            ),
        };
        self.notice(id, &said);
    }

    fn told(
        &mut self,
        id: TabId,
        value: &str,
        done: Result<Result<(), Refusal>, lino_protocol::WireError>,
    ) {
        match done {
            Ok(Ok(())) => {}
            Ok(Err(refusal)) => self.refuse(id, refusal, value),
            Err(error) => self.notice(id, &error.message),
        }
    }

    /// Routes the pages' changes to the library; true when the message was one.
    pub fn library_message(&mut self, id: TabId, kind: &str, message: &Value) -> bool {
        let text = |name: &str| message[name].as_str().unwrap_or_default().to_owned();
        let number = |name: &str| {
            message[name]
                .as_u64()
                .and_then(|number| u32::try_from(number).ok())
        };
        let paper = number("id").unwrap_or_default();
        let collection = number("collection");
        match kind {
            "paper-view" => {
                if let Some(tab) = self.tabs.get_mut(&id) {
                    tab.collection = collection;
                }
                return true;
            }
            "paper-add-files" => {
                let dialog = self.dialog(id).add_filter("PDF", &["pdf"]);
                if let Some(pdfs) = dialog.pick_files() {
                    self.add_papers(id, pdfs, collection);
                }
                return true;
            }
            "paper-add-folder" => {
                if let Some(folder) = self.dialog(id).pick_folder() {
                    match WorkspaceRuntime::open(&folder)
                        .and_then(|found| found.pdfs(&std::sync::atomic::AtomicBool::new(false)))
                    {
                        Ok((found, _)) => {
                            let pdfs = found
                                .into_iter()
                                .map(|entry| folder.join(entry.path))
                                .collect();
                            self.add_papers(id, pdfs, collection);
                        }
                        Err(error) => self.notice(id, &error.message),
                    }
                }
                return true;
            }
            "paper-import" => {
                if let Some(bib) = self.dialog(id).add_filter("BibTeX", &["bib"]).pick_file() {
                    self.import_papers(id, bib);
                }
                return true;
            }
            "paper-add-identifier" => {
                let (identifier, look_up) = (text("identifier"), self.finder());
                self.library_job(id, move |runtime| {
                    let entry = match look_up(&identifier) {
                        EntryLookup::Found { text, .. } => text,
                        EntryLookup::Failed { reason } => return LibraryNews::NotFound(reason),
                    };
                    match runtime.add_entry(&entry) {
                        Ok(Some(added)) => {
                            if let Some(collection) = collection {
                                let _ = runtime.place_paper(added.id, collection, true);
                            }
                            LibraryNews::Found {
                                id: added.id,
                                present: added.present,
                            }
                        }
                        Ok(None) => LibraryNews::NotFound(LookupFailure::Unreadable),
                        Err(error) => LibraryNews::Failed(error.message),
                    }
                });
                return true;
            }
            "paper-add" => {
                self.add_read_paper(id, text("text"));
                return true;
            }
            "paper-look-up" => {
                let (identifier, look_up) = (text("identifier"), self.finder());
                self.library_job(id, move |runtime| LibraryNews::LookedUp {
                    id: paper,
                    failed: describe(runtime, look_up, paper, &identifier),
                });
                return true;
            }
            "paper-attach" => {
                let dialog = self.dialog(id).add_filter("PDF", &["pdf"]);
                if let Some(pdf) = dialog.pick_file() {
                    self.library_job(id, move |runtime| match runtime.attach_pdf(paper, &pdf) {
                        Ok(_) => LibraryNews::Changed,
                        Err(error) => LibraryNews::Failed(error.message),
                    });
                }
                return true;
            }
            "paper-export" => {
                self.export_papers(id, collection, &text("name"));
                return true;
            }
            "paper-remove" => {
                self.remove_paper(id, paper, &text("title"));
                return true;
            }
            "paper-edit" => {
                let detail = match message["detail"].as_str() {
                    Some("title") => Detail::Title,
                    Some("authors") => Detail::Authors,
                    Some("year") => Detail::Year,
                    Some("source") => Detail::Source,
                    Some("identifier") => Detail::Identifier,
                    Some("key") => Detail::Key,
                    _ => return true,
                };
                let value = text("value");
                let done = self.runtime.edit_paper(paper, detail, &value);
                self.told(id, &value, done);
            }
            "paper-tags" => {
                let tags: Vec<String> =
                    serde_json::from_value(message["tags"].clone()).unwrap_or_default();
                let done = self.runtime.tag_paper(paper, &tags);
                self.told(id, "", done);
                // Neither tags nor collections change what a document can cite.
                self.list_papers();
                return true;
            }
            "paper-collection" => {
                let done = match message["action"].as_str() {
                    // With a paper, that paper is put in it.
                    Some("add") => self.runtime.add_collection(&text("name")).and_then(|made| {
                        match made.zip(number("id")) {
                            Some((made, paper)) => {
                                self.runtime.place_paper(paper, made, true).map(|_| ())
                            }
                            None => Ok(()),
                        }
                    }),
                    Some("rename") => self
                        .runtime
                        .rename_collection(collection.unwrap_or_default(), &text("name")),
                    Some("remove") => self
                        .runtime
                        .remove_collection(collection.unwrap_or_default()),
                    Some("place") => self
                        .runtime
                        .place_paper(
                            paper,
                            collection.unwrap_or_default(),
                            message["inside"] == json!(true),
                        )
                        .map(|_| ()),
                    _ => Ok(()),
                };
                if let Err(error) = done {
                    self.notice(id, &error.message);
                }
                self.list_papers();
                return true;
            }
            _ => return false,
        }
        self.library_changed();
        true
    }

    fn export_papers(&mut self, id: TabId, collection: Option<u32>, name: &str) {
        let name = name.replace(['/', ':', '\\'], "-");
        let dialog = self
            .dialog(id)
            .add_filter("BibTeX", &["bib"])
            .set_file_name(format!("{name}.bib"));
        let Some(path) = dialog.save_file() else {
            return;
        };
        let said = match self.runtime.export_bibliography(&path, collection) {
            Ok(()) => self.text("library.exported", "Exported to %@.", &[&base(&path)]),
            Err(error) => error.message,
        };
        self.notice(id, &said);
    }

    /// Asks, then moves the paper's folder to the Trash and takes it off the list.
    fn remove_paper(&mut self, id: TabId, paper: u32, title: &str) {
        let folder = self.runtime.paper_folder(paper);
        let inside = |path: &Path| {
            folder
                .as_ref()
                .is_some_and(|folder| path.starts_with(folder))
        };
        let tabs: Vec<TabId> = self.tabs.keys().copied().collect();
        // Its note may have words that are not saved yet.
        let writing = tabs
            .iter()
            .filter_map(|tab| self.document_file(*tab))
            .find(|path| inside(path));
        if let Some(note) = writing {
            let said = self.text("library.closeFirst", "Close %@ first.", &[&base(&note)]);
            return self.notice(id, &said);
        }
        if !self.confirm_removal(id, title, folder.is_some()) {
            return;
        }
        for tab in tabs {
            let reading = self.tabs.get(&tab).and_then(|tab| tab.reading.clone());
            if let Some(pdf) = reading.filter(|pdf| inside(pdf)) {
                self.reading_writes.forget(&pdf);
                self.close_tab(tab);
            }
        }
        let gate = self.reading_writes.clone();
        self.library_job(id, move |runtime| {
            match gate.between_writes(|| runtime.remove_paper(paper)) {
                Ok(()) => LibraryNews::Changed,
                Err(error) => LibraryNews::Failed(error.message),
            }
        });
    }

    fn confirm_removal(&self, id: TabId, title: &str, files: bool) -> bool {
        // A dialog would stall an automated run, which removes only its own fixtures.
        if self.options.verifying {
            return true;
        }
        let remove = self.text("settings.removeFolder", "Remove", &[]);
        let dialog = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title(self.text("library.removeTitle", "Remove “%@”?", &[title]))
            .set_description(if files {
                self.text(
                    "library.removeDetail",
                    "The library’s copy of the PDF, with its highlights and note, moves to the Trash. Files outside the library stay as they are.",
                    &[],
                )
            } else {
                self.text(
                    "library.removeEntry",
                    "It is taken out of your library. Documents that cite it keep their own entry.",
                    &[],
                )
            })
            .set_buttons(rfd::MessageButtons::OkCancelCustom(
                remove.clone(),
                self.text("button.cancel", "Cancel", &[]),
            ));
        let dialog = match self.tabs.get(&id) {
            Some(tab) => dialog.set_parent(tab.window.as_ref()),
            None => dialog,
        };
        matches!(dialog.show(), rfd::MessageDialogResult::Custom(label) if label == remove)
    }

    /// Settings' and the Papers tab's buttons about the library's folder.
    pub fn library_folder_action(&mut self, id: TabId, action: &str) {
        let folder = match action {
            "reveal" => {
                if let Some(folder) = self.runtime.library_folder() {
                    crate::files::open_externally(&folder.join("library.json"), true);
                }
                return;
            }
            "change" => self.dialog(id).pick_folder(),
            "new" => usual_library(self.options.isolated.then_some(self.data.as_path())),
            _ => None,
        };
        let Some(folder) = folder else {
            return;
        };
        let used = match action {
            "new" => self.runtime.start_library(&folder),
            _ => self.runtime.use_library_folder(&folder),
        };
        match used {
            Ok(()) => self.library_changed(),
            Err(error) => self.report(id, &error.message),
        }
    }

    /// Where the library is, for Settings to show; none until something is added to it.
    pub fn library_place(&self) -> Option<String> {
        self.runtime
            .library_folder()
            .map(|folder| folder.to_string_lossy().into_owned())
    }
    fn tell_library_place(&self) {
        let place = self.library_place();
        for tab in self.tabs.keys() {
            self.shell_update(*tab, json!({ "libraryPlace": place }));
        }
    }
}
