//! Launch options that check the app: `--show` runs shell commands, `--snapshot`
//! captures the window, and `--verify` runs a smoke suite in the page and checks its
//! report against what the host itself sees.
use crate::{
    host::{script_string, Host, TabId},
    UserEvent,
};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};

/// Whether an automated run has shown its first document.
static FIRST_SHOWN: AtomicBool = AtomicBool::new(false);
/// How long an automated run may take to show its first document; a cold launch takes
/// about two seconds.
const LAUNCH_LIMIT: Duration = Duration::from_secs(30);

/// An automated run (`--verify`, `--snapshot`) that has not shown its first document in
/// time never will: the launch file could not open, or Lino could not finish launching,
/// as in a sandboxed shell that keeps it from the window server and Launch Services.
/// It says so and quits instead of idling unseen. Called before the event loop starts,
/// which such a launch never gets past.
pub fn watch_launch(verifying: bool) {
    std::thread::spawn(move || {
        std::thread::sleep(LAUNCH_LIMIT);
        if FIRST_SHOWN.load(Ordering::SeqCst) {
            return;
        }
        let problem = format!(
            "no document was shown within {} s: the launch file did not open, or Lino could not finish launching (a sandboxed shell blocks the window server and Launch Services)",
            LAUNCH_LIMIT.as_secs()
        );
        eprintln!("launch: {problem}");
        if verifying {
            println!(
                "{}",
                json!({ "passed": [], "failed": [format!("launch: {problem}")] })
            );
        }
        std::process::exit(3);
    });
}

impl Host {
    /// After the first document appears: `--show`, `--snapshot` and `--verify`.
    pub fn first_document_shown(&mut self, id: TabId) {
        FIRST_SHOWN.store(true, Ordering::SeqCst);
        // Several commands may be given, separated by commas, such as `toggle-sidebar,add-by-doi`.
        if let Some(commands) = self.options.show.take() {
            for command in commands.split(',').map(str::trim).filter(|c| !c.is_empty()) {
                self.shell(id, &format!("command({})", script_string(command)));
            }
        }
        if self.options.snapshot.is_some() {
            let proxy = self.proxy.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1500));
                let _ = proxy.send_event(UserEvent::Snapshot(id));
            });
        }
        if self.options.verify {
            self.options.verify = false;
            // The smoke test reads English labels, whatever the system language.
            if self.preferences.values.language != "en" {
                let mut values = self.preferences.values.clone();
                values.language = "en".into();
                self.set_preferences(id, values);
            }
            // A LaTeX launch file runs the compile and preview suite instead, a chapter
            // of a LaTeX project the project suite, and a bibliography the library suite.
            self.eval(
                id,
                if self.options.verify_project {
                    include_str!("../verify/latex-project.js")
                } else if self.options.verify_bibliography {
                    include_str!("../verify/bibliography.js")
                } else if self.options.verify_reading {
                    include_str!("../verify/reading.js")
                } else if self.options.verify_latex {
                    include_str!("../verify/latex.js")
                } else {
                    include_str!("../verify/markdown.js")
                },
            );
        }
    }
    /// Waits for one round trip to the page, so anything drawn before it is in the capture.
    /// Captures what the window shows: its chosen tab, which other files opened at launch
    /// may have replaced since the first document appeared.
    pub fn take_snapshot(&self, id: TabId) {
        // A library that `--show` asked for is what the picture is of.
        let id = self
            .tabs
            .iter()
            .find(|(_, tab)| tab.library)
            .map_or(id, |(library, _)| *library);
        let id = self
            .tabs
            .get(&id)
            .and_then(|tab| self.frames.get(&tab.frame))
            .map_or(id, |entry| entry.shown);
        let Some(doc) = self.tabs.get(&id) else {
            return;
        };
        let proxy = Mutex::new(self.proxy.clone());
        let _ = doc
            .page
            .evaluate_script_with_callback("document.body.offsetHeight", move |_| {
                if let Ok(proxy) = proxy.lock() {
                    let _ = proxy.send_event(UserEvent::SnapshotReady(id));
                }
            });
    }
    pub fn capture_snapshot(&mut self, id: TabId) {
        let Some(path) = self.options.snapshot.take() else {
            return;
        };
        #[cfg(target_os = "macos")]
        if let Some(doc) = self.tabs.get(&id) {
            let proxy = self.proxy.clone();
            crate::snapshot::capture(&doc.page, path, move |result| {
                if let Err(error) = result {
                    eprintln!("snapshot: {error}");
                }
                let _ = proxy.send_event(UserEvent::SnapshotTaken);
            });
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = id;
            eprintln!(
                "snapshot: not available on this platform ({})",
                path.display()
            );
            self.exit = true;
        }
    }
    pub(crate) fn verify_report(&mut self, id: TabId, message: &Value) {
        let mut passed: Vec<Value> = message["passed"].as_array().cloned().unwrap_or_default();
        let mut failed: Vec<Value> = message["failed"].as_array().cloned().unwrap_or_default();
        if message["suite"] == json!("reading") {
            // The second run ends on the preprint the Library opened in front; the
            // menus are checked with this tab chosen again.
            self.select_tab(id);
            let path = self.tabs.get(&id).and_then(|tab| tab.reading.clone());
            let served = self
                .pdfs
                .lock()
                .ok()
                .and_then(|files| files.get(&crate::reading::served(id)).cloned());
            let (state, problem) = path
                .as_deref()
                .map(lino_runtime::reading::load_reading_state)
                .unwrap_or_default();
            let page = message["page"].as_u64().unwrap_or_default() as u32;
            let mut check = |name: &str, ok: bool| {
                if ok {
                    passed.push(json!(name))
                } else {
                    failed.push(json!(name))
                }
            };
            // The note beside the PDF is in view at the end of both runs: the menus are
            // the note's, while the tab still carries the PDF's name.
            check(
                "menus-follow-the-note-beside",
                self.note_shown(id) && !self.menus.reading_tools(),
            );
            check(
                "tab-keeps-the-pdf-name",
                self.tabs
                    .get(&id)
                    .and_then(|tab| tab.document.label.as_deref())
                    .is_some_and(|label| label.ends_with(".pdf")),
            );
            // The added paper is in My Library's file under a key of its own, after the
            // entry that had its key, which is left as it was.
            let library = self
                .runtime
                .library_file()
                .and_then(|library| std::fs::read_to_string(library).ok())
                .unwrap_or_default();
            check(
                "paper-is-added-to-my-library",
                library.contains("@book{test2024,\n  author = {Other, Author},")
                    && library.matches("@article{test2024b,").count() == 1
                    && library.contains("10.5555/lino.reading.2024"),
            );
            check(
                "pdf-is-unchanged",
                path.as_ref()
                    .and_then(|path| std::fs::read(path).ok())
                    .zip(served)
                    .is_some_and(|(now, opened)| now == *opened),
            );
            check(
                "place-and-bookmark-are-kept-beside-the-pdf",
                problem.is_none()
                    && state.position.is_some_and(|position| position.page == page)
                    && state.bookmarks.len() == 1
                    && state.bookmarks[0].page == page
                    && state.bookmarks[0].label == "Method",
            );
            check(
                "highlight-is-kept-beside-the-pdf",
                state.highlights.len() == 1
                    && state.highlights[0].page == page
                    && !state.highlights[0].text.trim().is_empty(),
            );
            if message["resumed"] != json!(true) {
                let note = path
                    .as_deref()
                    .and_then(lino_runtime::reading::note_file)
                    .unwrap_or_default();
                let file = |path: &std::path::Path, stem: bool| {
                    let name = if stem {
                        path.file_stem()
                    } else {
                        path.file_name()
                    };
                    name.map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_default()
                };
                let pdf = path.clone().unwrap_or_default();
                let heading = format!("# {}\n", file(&pdf, true));
                let link = format!("{}#page={page}))\n", file(&pdf, false).replace(' ', "%20"));
                let quotes =
                    |text: &str| text.lines().filter(|line| line.starts_with("> ")).count();
                let saved = std::fs::read_to_string(&note).unwrap_or_default();
                // The first quote went to the closed note's file; the second, with the
                // note open, into its editor as an unsaved edit.
                check(
                    "note-is-made-beside-the-pdf-with-the-quote",
                    saved.starts_with(&heading) && saved.contains(&link) && quotes(&saved) == 1,
                );
                let open = self
                    .open_tab_of(&note)
                    .and_then(|tab| self.tabs.get(&tab))
                    .is_some_and(|tab| tab.document.dirty);
                let edited = self.runtime.bibliography_text(&note).unwrap_or_default();
                check(
                    "open-note-holds-the-second-quote-unsaved",
                    open && quotes(&edited) == 2,
                );
            } else {
                // The Library window: the preprint it read is remembered in the data
                // folder, nothing new is beside it, and its row opened it in this window.
                let preprint = path
                    .as_deref()
                    .and_then(std::path::Path::parent)
                    .map(|folder| folder.join("Preprints").join("preprint.pdf"))
                    .unwrap_or_default();
                self.runtime.keep_papers();
                let cache =
                    std::fs::read_to_string(self.data.join("papers.json")).unwrap_or_default();
                check(
                    "identified-pdfs-are-remembered-in-the-data-folder",
                    cache.contains("preprint.pdf")
                        && cache.contains("arXiv:2101.00001")
                        && cache.contains("10.5555/lino.reading.2024"),
                );
                let beside = std::fs::read_dir(preprint.parent().unwrap_or(&preprint))
                    .map(|entries| entries.count())
                    .unwrap_or_default();
                check("nothing-is-written-beside-an-identified-pdf", beside == 1);
                let frame =
                    |id: Option<TabId>| id.and_then(|id| self.tabs.get(&id)).map(|tab| tab.frame);
                let opened = frame(self.reading_tab_of(&preprint));
                check(
                    "library-paper-opens-in-the-documents-window",
                    opened.is_some() && opened == frame(Some(id)),
                );
                let library = frame(self.library_tab());
                check(
                    "library-window-holds-no-document",
                    library.is_some_and(|library| {
                        Some(library) != opened
                            && self
                                .frames
                                .get(&library)
                                .is_some_and(|frame| frame.tabs.len() == 1 && frame.spare.is_none())
                    }),
                );
            }
            println!("{}", json!({ "passed": passed, "failed": failed }));
            std::process::exit(if failed.is_empty() { 0 } else { 1 });
        }
        if message["suite"] == json!("bibliography") {
            let root = self.root(id).map(PathBuf::from).unwrap_or_default();
            let saved = std::fs::read_to_string(root.join("refs.bib")).unwrap_or_default();
            // Cite brought the LaTeX tab forward and wrote in it.
            let cited = self
                .active
                .and_then(|active| self.tabs.get(&active))
                .is_some_and(|doc| doc.document.latex && doc.document.dirty);
            let latex_menus = self.menus.latex_tools();
            // The entry, with its @string, went to the paper's open paper.bib as an edit.
            let paper_bib = root.join("paper.bib");
            let brought = self
                .open_tab_of(&paper_bib)
                .and_then(|tab| self.tabs.get(&tab))
                .is_some_and(|doc| doc.document.dirty)
                && self
                    .runtime
                    .bibliography_text(&paper_bib)
                    .is_ok_and(|text| {
                        text.contains("@string{tugboat") && text.contains("@article{lamport1986,")
                    })
                && !std::fs::read_to_string(&paper_bib)
                    .unwrap_or_default()
                    .contains("lamport1986");
            self.select_tab(id);
            let mut check = |name: &str, ok: bool| {
                if ok {
                    passed.push(json!(name))
                } else {
                    failed.push(json!(name))
                }
            };
            check(
                "saved-bibliography-has-the-edits",
                [
                    "@article{example2020,",
                    "journal = {Journal of Tests}",
                    "@book{new2024,",
                    "@misc{typed,",
                ]
                .iter()
                .all(|text| saved.contains(text))
                    && !saved.contains("new2024b"),
            );
            check("cite-writes-in-the-latex-document", cited);
            check("cite-brings-the-entry-to-the-papers-bib", brought);
            check("menus-follow-the-latex-tab", latex_menus);
            check(
                "menus-offer-bibliography-tools",
                self.menus.bibliography_tools(),
            );
            println!("{}", json!({ "passed": passed, "failed": failed }));
            std::process::exit(if failed.is_empty() { 0 } else { 1 });
        }
        if message["suite"] == json!("latex") || message["suite"] == json!("latex-project") {
            let root = self.root(id).map(PathBuf::from).unwrap_or_default();
            let mut check = |name: &str, ok: bool| {
                if ok {
                    passed.push(json!(name))
                } else {
                    failed.push(json!(name))
                }
            };
            // A project's PDF takes its main file's name.
            let saved = if message["suite"] == json!("latex") {
                "Paper.pdf"
            } else {
                "thesis.pdf"
            };
            check(
                "saved-pdf-is-a-pdf",
                std::fs::read(root.join(saved))
                    .unwrap_or_default()
                    .starts_with(b"%PDF-"),
            );
            check("menus-offer-latex-tools", self.menus.latex_tools());
            println!("{}", json!({ "passed": passed, "failed": failed }));
            std::process::exit(if failed.is_empty() { 0 } else { 1 });
        }
        let saved = self.root(id).and_then(|root| {
            std::fs::read_to_string(std::path::Path::new(&root).join(message["file"].as_str()?))
                .ok()
        });
        let mut check = |name: &str, ok: bool| {
            if ok {
                passed.push(json!(name))
            } else {
                failed.push(json!(name))
            }
        };
        check(
            "saved-file-contains-the-edit",
            matches!((saved, message["text"].as_str()), (Some(saved), Some(text)) if saved.contains(text)),
        );
        let root = self.root(id).map(PathBuf::from).unwrap_or_default();
        let exported = |name: &str| std::fs::read(root.join(name)).unwrap_or_default();
        check(
            "html-export-is-a-page",
            String::from_utf8_lossy(&exported("Writing.html")).contains("<html"),
        );
        check(
            "pdf-export-is-a-pdf",
            exported("Writing.pdf").starts_with(b"%PDF-"),
        );
        check(
            "new-document-opens-in-a-tab",
            self.frames.len() == 1 && self.frames.values().all(|frame| frame.tabs.len() == 2),
        );
        check("menus-offer-markdown-tools", !self.menus.latex_tools());
        check(
            "sidebar-width-is-remembered",
            self.data.join("window.json").is_file(),
        );
        let drafts = std::fs::read_dir(self.data.join("Recovery"))
            .map(|entries| {
                entries
                    .flatten()
                    .filter(|entry| entry.file_name().to_string_lossy().ends_with(".recovery"))
                    .count()
            })
            .unwrap_or(0);
        check("unsaved-edit-is-kept-as-a-draft", drafts > 0);
        println!("{}", json!({ "passed": passed, "failed": failed }));
        std::process::exit(if failed.is_empty() { 0 } else { 1 });
    }
}
