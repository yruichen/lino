//! LaTeX: compiles a document's project (its main file, with the open documents' text in
//! place) with the chosen engine on a worker thread, hands the PDF and log to the preview
//! beside every document of the project, moves between source lines and the PDF through
//! SyncTeX, and saves the PDF where the user chooses. The runtime owns the job's identity
//! checks; a newer compile of the same main file cancels the one running.
use crate::{
    host::{Host, ProjectBuild, TabId},
    UserEvent,
};
use lino_protocol::{CompileDiagnosticSeverity, CompileJobState, CompileProfile};
use lino_runtime::{CompileJob, PdfPositions};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

/// Where this platform's usual TeX distribution is downloaded.
const TEX_DOWNLOAD: &str = if cfg!(target_os = "macos") {
    "https://www.tug.org/mactex/"
} else if cfg!(windows) {
    "https://miktex.org/download"
} else {
    "https://www.tug.org/texlive/"
};

/// Opens the TeX download page in the browser; the page names no address of its own.
pub fn open_tex_download() {
    crate::files::open_externally(Path::new(TEX_DOWNLOAD), false);
}

impl Host {
    /// Compiles the tab's project as the editors have it now, saved to disk or not.
    pub fn compile(&mut self, id: TabId) {
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        if !doc.document.latex {
            return;
        }
        // The compile runs beside the file, so the document needs one.
        if !doc.document.has_file {
            let message = self.text(
                "latex.saveToCompile",
                "Save the document to compile it.",
                &[],
            );
            return self.compile_state(id, json!({ "state": "failed", "message": message }));
        }
        let main = match &doc.project {
            Some(project) => project.main.clone(),
            // The project is read as the document arrives; a compile asked for sooner
            // runs once it is known.
            None => {
                doc.compile_waiting = true;
                return self.read_project(id);
            }
        };
        let Some(main) = main else {
            let message = self.text(
                "latex.chooseMain",
                "Several main files include this file. Choose one in the sidebar to compile.",
                &[],
            );
            return self.compile_state(id, json!({ "state": "failed", "message": message }));
        };
        let profile = lino_runtime::profile_named(&self.preferences.values.latex_engine)
            .unwrap_or(CompileProfile::LatexmkXelatex);
        self.call(id, "compileIdentity", vec![], move |host, id, identity| {
            let started = identity.and_then(|identity| {
                let field = |name: &str| identity[name].as_str().unwrap_or_default().to_owned();
                host.runtime
                    .begin_project_compile(&field("session_id"), &field("epoch"), &main, profile)
                    .map_err(|error| error.message)
            });
            let job = match started {
                Ok(job) => job,
                Err(error) => {
                    return host.compile_state(id, json!({ "state": "failed", "message": error }))
                }
            };
            if !host.builds.contains_key(&main) {
                host.next_build += 1;
                host.builds.insert(
                    main.clone(),
                    ProjectBuild {
                        key: host.next_build,
                        job: None,
                        shown: None,
                        recalled: None,
                    },
                );
            }
            if let Some(previous) = host
                .builds
                .get_mut(&main)
                .and_then(|build| build.job.replace(job.clone()))
            {
                previous.cancel();
            }
            host.project_state(&main, json!({ "state": "compiling" }));
            let proxy = host.proxy.clone();
            std::thread::spawn(move || {
                let _ = job.run();
                let _ = proxy.send_event(UserEvent::Compiled(main, job));
            });
        });
    }
    /// A compile finished. Only the main file's latest job may change its preview; a
    /// result for an older revision leaves the last PDF in place, marked out of date.
    pub fn compiled(&mut self, main: PathBuf, job: Arc<CompileJob>) {
        let Some(build) = self.builds.get(&main) else {
            return;
        };
        if !build
            .job
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, &job))
        {
            return;
        }
        let key = build.key;
        let status = match job.status() {
            Ok(status) => status,
            Err(error) => {
                return self.project_state(
                    &main,
                    json!({ "state": "failed", "message": error.message }),
                )
            }
        };
        let mut update = json!({
            "state": status.state,
            "stale": status.stale,
            "diagnostics": status.diagnostics,
            "engine": status.profile,
            // The page offers these names wherever a label or citation key is typed.
            "symbols": job.symbols(),
            // The Project page says when the PDF was made.
            "finished": std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_millis() as u64)
                .unwrap_or_default(),
        });
        // The log, as the engine wrote it, is there to read beside the PDF.
        if let Some(log) = &status.log {
            if let Ok(mut files) = self.pdfs.lock() {
                files.insert(format!("{key}.log"), Arc::new(log.clone().into_bytes()));
            }
            update["log"] = json!(format!("compiled/{key}.log?job={}", status.job_id));
        }
        match status.state {
            CompileJobState::Succeeded if !status.stale => match job.pdf() {
                Ok(bytes) => {
                    if let Ok(mut files) = self.pdfs.lock() {
                        files.insert(format!("{key}.pdf"), Arc::new(bytes));
                    }
                    // The job in the address makes each result a new resource for the page.
                    update["pdf"] = json!(format!("compiled/{key}.pdf?job={}", status.job_id));
                }
                Err(error) => {
                    update["state"] = json!("failed");
                    update["message"] = json!(error.message);
                }
            },
            CompileJobState::Failed
                if !status
                    .diagnostics
                    .iter()
                    .any(|item| item.severity == CompileDiagnosticSeverity::Error) =>
            {
                // Without located errors, the end of the log says what went wrong, unless
                // there is no TeX to run: the page then explains how to get one.
                if self.runtime.latex_available(status.profile) {
                    update["message"] = json!(log_tail(status.log.as_deref().unwrap_or_default()));
                } else {
                    update["missing"] = json!(true);
                    update.as_object_mut().map(|fields| fields.remove("log"));
                }
            }
            _ => {}
        }
        if let Some(build) = self.builds.get_mut(&main) {
            if update.get("pdf").is_some() {
                build.recalled = None;
            } else if let Some(pdf) = build.shown.as_ref().and_then(|shown| shown.get("pdf")) {
                // The last PDF stays, for documents of the project opened later too.
                update["pdf"] = pdf.clone();
            }
            build.shown = Some(update.clone());
        }
        self.project_state(&main, update);
    }
    /// Shows a compile's state beside every open document of the main file's project.
    pub fn project_state(&self, main: &Path, update: Value) {
        let tabs: Vec<TabId> = self
            .tabs
            .iter()
            .filter(|(_, doc)| {
                doc.project
                    .as_ref()
                    .is_some_and(|project| project.main.as_deref() == Some(main))
            })
            .map(|(id, _)| *id)
            .collect();
        for id in tabs {
            self.compile_state(id, update.clone());
        }
    }
    /// A project opened again shows what its last build left, warnings and log included,
    /// until it compiles anew; it is marked out of date when a source changed since.
    pub fn recall_build(&mut self, main: &Path) {
        if self.builds.contains_key(main) {
            return;
        }
        let profile = lino_runtime::profile_named(&self.preferences.values.latex_engine)
            .unwrap_or(CompileProfile::LatexmkXelatex);
        let Some(last) = self.runtime.last_project_build(main, profile) else {
            return;
        };
        self.next_build += 1;
        let key = self.next_build;
        let (has_pdf, has_log) = (last.pdf.is_some(), last.log.is_some());
        if let Ok(mut files) = self.pdfs.lock() {
            if let Some(pdf) = last.pdf {
                files.insert(format!("{key}.pdf"), Arc::new(pdf));
            }
            if let Some(log) = last.log {
                files.insert(format!("{key}.log"), Arc::new(log.into_bytes()));
            }
        }
        let mut shown = json!({
            "state": if last.failed { "failed" } else { "succeeded" },
            "stale": last.stale,
            "diagnostics": last.diagnostics,
            "engine": last.profile,
            "symbols": last.symbols,
            "finished": last.written
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_millis() as u64)
                .unwrap_or_default(),
        });
        if has_pdf {
            shown["pdf"] = json!(format!("compiled/{key}.pdf?job=0"));
        }
        if has_log {
            shown["log"] = json!(format!("compiled/{key}.log?job=0"));
        }
        self.builds.insert(
            main.to_owned(),
            ProjectBuild {
                key,
                job: None,
                shown: Some(shown),
                recalled: last.positions,
            },
        );
    }
    /// What the preview of a document joining its project shows: the last result, still
    /// marked as compiling while a compile runs.
    pub fn joined_state(&self, main: Option<&Path>) -> Value {
        let Some(build) = main.and_then(|main| self.builds.get(main)) else {
            return Value::Null;
        };
        let running = build.job.as_ref().is_some_and(|job| job.running());
        match (&build.shown, running) {
            (Some(shown), true) => {
                let mut shown = shown.clone();
                shown["state"] = json!("compiling");
                shown
            }
            (Some(shown), false) => shown.clone(),
            (None, true) => json!({ "state": "compiling" }),
            (None, false) => Value::Null,
        }
    }
    /// Where the PDF beside the tab was typeset from.
    fn positions(&self, id: TabId) -> Option<PdfPositions> {
        let main = self.tabs.get(&id)?.project.as_ref()?.main.as_ref()?;
        let build = self.builds.get(main)?;
        build
            .job
            .as_ref()
            .and_then(|job| job.positions())
            .or_else(|| build.recalled.clone())
    }
    /// The tab's document on disk.
    pub fn document_file(&self, id: TabId) -> Option<PathBuf> {
        let session = self.tabs.get(&id)?.document.session.clone()?;
        self.runtime
            .document_path(&session)
            .ok()?
            .map(PathBuf::from)
    }
    /// A click in the PDF: goes to the source line typeset there, opening the project file
    /// it belongs to when that is another one.
    pub fn show_source(&mut self, id: TabId, page: u32, x: f64, y: f64) {
        let Some(position) = self
            .positions(id)
            .and_then(|positions| positions.source_at(page, x, y))
        else {
            return;
        };
        let Some(project) = self.tabs.get(&id).and_then(|doc| doc.project.as_ref()) else {
            return;
        };
        if position.file == project.current {
            self.call(
                id,
                "navigateLine",
                vec![json!(position.line)],
                |host, id, _| host.focus_editor(id),
            );
        } else {
            let path = project.folder.join(&position.file);
            self.open_at(id, path, position.line);
        }
    }
    /// The source line `line` of this document, shown in the PDF.
    pub fn show_in_pdf(&mut self, id: TabId, line: u32) {
        let Some(positions) = self.positions(id) else {
            return;
        };
        let Some(current) = self
            .tabs
            .get(&id)
            .and_then(|doc| doc.project.as_ref())
            .map(|project| project.current.clone())
        else {
            return;
        };
        let rects = positions.pdf_at(&current, line);
        self.shell(id, &format!("highlightPdf({})", json!(rects)));
    }
    /// Lets go of compiles no open document belongs to any more: their job stops and their
    /// PDF and log leave the page server.
    pub fn release_builds(&mut self) {
        let used: Vec<PathBuf> = self
            .tabs
            .values()
            .filter_map(|doc| doc.project.as_ref()?.main.clone())
            .collect();
        let unused: Vec<PathBuf> = self
            .builds
            .keys()
            .filter(|main| !used.contains(main))
            .cloned()
            .collect();
        for main in unused {
            if let Some(build) = self.builds.remove(&main) {
                if let Some(job) = build.job {
                    job.cancel();
                }
                if let Ok(mut files) = self.pdfs.lock() {
                    files.remove(&format!("{}.pdf", build.key));
                    files.remove(&format!("{}.log", build.key));
                }
            }
        }
    }
    /// Shows a compile state in one tab, naming its document within the project so the
    /// page knows which diagnostics are its own.
    pub fn compile_state(&self, id: TabId, mut state: Value) {
        if let (Some(fields), Some(project)) = (
            state.as_object_mut(),
            self.tabs.get(&id).and_then(|doc| doc.project.as_ref()),
        ) {
            fields.insert("file".into(), json!(project.current));
        }
        self.shell_update(id, json!({ "compile": state }));
    }
    /// Saves the PDF shown beside the tab through the runtime, which never overwrites an
    /// open document.
    pub fn save_pdf(&mut self, id: TabId) {
        let Some(doc) = self.tabs.get(&id) else {
            return;
        };
        let Some(key) = doc
            .project
            .as_ref()
            .and_then(|project| self.builds.get(project.main.as_ref()?))
            .map(|build| build.key)
        else {
            return;
        };
        let shown = self
            .pdfs
            .lock()
            .ok()
            .and_then(|files| files.get(&format!("{key}.pdf")).cloned());
        let Some(pdf) = shown else {
            return;
        };
        // The PDF is the main file's, so it takes the main file's name.
        let name = doc
            .project
            .as_ref()
            .and_then(|project| project.main.as_ref())
            .and_then(|main| main.file_stem())
            .map(|stem| stem.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Untitled".into());
        // `--verify` saves beside the shown folder's files instead of asking.
        let chosen = if self.options.verifying {
            self.root(id)
                .map(|root| std::path::Path::new(&root).join(format!("{name}.pdf")))
        } else {
            rfd::FileDialog::new()
                .set_parent(doc.window.as_ref())
                .set_file_name(format!("{name}.pdf"))
                .add_filter("PDF", &["pdf"])
                .save_file()
        };
        let Some(path) = chosen else {
            return;
        };
        let target = match self.runtime.save_target(&path) {
            Ok(target) => target,
            Err(error) => return self.report(id, &error.message),
        };
        let saved = self.runtime.commit_pdf(target.clone(), &pdf);
        let _ = self.runtime.release_save_target(target);
        match saved {
            Ok(true) => self.notice(id, &self.text("latex.pdfSaved", "PDF saved", &[])),
            Ok(false) => self.notice(
                id,
                &self.text(
                    "latex.pdfSavedUnsynced",
                    "PDF saved; the disk may not have kept it yet",
                    &[],
                ),
            ),
            Err(error) => self.report(id, &error.message),
        }
    }
}

/// The last lines of a compiler log, for a failure the log parser could not place. latexmk
/// ends every failure with advice about its own options, which says nothing of this one.
fn log_tail(log: &str) -> String {
    let log = log.split("Latexmk: Sometimes, the -f option").next();
    let lines: Vec<&str> = log
        .unwrap_or_default()
        .lines()
        .filter(|line| !line.trim().is_empty())
        .collect();
    lines[lines.len().saturating_sub(6)..].join("\n")
}
