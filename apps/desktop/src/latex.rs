//! LaTeX: compiles the tab's document with the chosen engine on a worker thread, hands
//! the PDF and log to the preview beside the source, moves between source lines and the
//! PDF through SyncTeX, and saves the PDF where the user chooses. The runtime owns the
//! job's identity checks; a newer compile cancels the one running.
use crate::{
    host::{Host, TabId},
    UserEvent,
};
use lino_protocol::{CompileDiagnosticSeverity, CompileJobState, CompileProfile};
use lino_runtime::CompileJob;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

impl Host {
    /// Compiles the tab's LaTeX document as the editor has it now, saved to disk or not.
    pub fn compile(&mut self, id: TabId) {
        let Some(doc) = self.tabs.get(&id) else {
            return;
        };
        if !doc.document.latex {
            return;
        }
        // The compile runs beside the file, so the document needs one.
        if !doc.document.has_file {
            return self.compile_state(
                id,
                json!({ "state": "failed", "message": "Save the document before compiling." }),
            );
        }
        let profile = match self.preferences.values.latex_engine.as_str() {
            "lualatex" => CompileProfile::LatexmkLualatex,
            "pdflatex" => CompileProfile::LatexmkPdflatex,
            _ => CompileProfile::LatexmkXelatex,
        };
        self.call(id, "compileIdentity", vec![], move |host, id, identity| {
            let started = identity.and_then(|identity| {
                let field = |name: &str| identity[name].as_str().unwrap_or_default().to_owned();
                host.runtime
                    .begin_document_compile(&field("session_id"), &field("epoch"), profile)
                    .map_err(|error| error.message)
            });
            let job = match started {
                Ok(job) => job,
                Err(error) => {
                    return host.compile_state(id, json!({ "state": "failed", "message": error }))
                }
            };
            if let Some(previous) = host
                .tabs
                .get_mut(&id)
                .and_then(|doc| doc.compile.replace(job.clone()))
            {
                previous.cancel();
            }
            host.compile_state(id, json!({ "state": "compiling" }));
            let proxy = host.proxy.clone();
            std::thread::spawn(move || {
                let _ = job.run();
                let _ = proxy.send_event(UserEvent::Compiled(id, job));
            });
        });
    }
    /// A compile finished. Only the tab's latest job may change its preview; a result for an
    /// older revision leaves the last PDF in place, marked out of date.
    pub fn compiled(&mut self, id: TabId, job: Arc<CompileJob>) {
        let current = self.tabs.get(&id).and_then(|doc| doc.compile.as_ref());
        if !current.is_some_and(|current| Arc::ptr_eq(current, &job)) {
            return;
        }
        let status = match job.status() {
            Ok(status) => status,
            Err(error) => {
                return self
                    .compile_state(id, json!({ "state": "failed", "message": error.message }))
            }
        };
        let mut update = json!({
            "state": status.state,
            "stale": status.stale,
            "diagnostics": status.diagnostics,
            "engine": status.profile,
            // The page offers these names wherever a label or citation key is typed.
            "symbols": job.symbols(),
            // Diagnostics name files from the project folder; the root is this document.
            "root": self.document_file(id).and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned())),
        });
        // The log, as the engine wrote it, is there to read beside the PDF.
        if let Some(log) = &status.log {
            if let Ok(mut files) = self.pdfs.lock() {
                files.insert(format!("{id}.log"), Arc::new(log.clone().into_bytes()));
            }
            update["log"] = json!(format!("compiled/{id}.log?job={}", status.job_id));
        }
        match status.state {
            CompileJobState::Succeeded if !status.stale => match job.pdf() {
                Ok(bytes) => {
                    if let Ok(mut files) = self.pdfs.lock() {
                        files.insert(format!("{id}.pdf"), Arc::new(bytes));
                    }
                    // The job in the address makes each result a new resource for the page.
                    update["pdf"] = json!(format!("compiled/{id}.pdf?job={}", status.job_id));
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
                // Without located errors, the end of the log says what went wrong.
                update["message"] = json!(log_tail(status.log.as_deref().unwrap_or_default()));
            }
            _ => {}
        }
        self.compile_state(id, update);
    }
    /// The tab's document on disk.
    fn document_file(&self, id: TabId) -> Option<PathBuf> {
        let session = self.tabs.get(&id)?.document.session.clone()?;
        self.runtime
            .document_path(&session)
            .ok()?
            .map(PathBuf::from)
    }
    /// A click in the PDF: goes to the source line typeset there, opening the project file
    /// it belongs to when that is another one.
    pub fn show_source(&mut self, id: TabId, page: u32, x: f64, y: f64) {
        let Some(job) = self.tabs.get(&id).and_then(|doc| doc.compile.clone()) else {
            return;
        };
        let (Some(position), Some(path)) = (job.source_at(page, x, y), self.document_file(id))
        else {
            return;
        };
        let own = path
            .file_name()
            .is_some_and(|name| name.to_string_lossy() == position.file);
        if own {
            self.call(
                id,
                "navigateLine",
                vec![json!(position.line)],
                |host, id, _| host.focus_editor(id),
            );
        } else if let Some(folder) = path.parent() {
            self.open_here(id, folder.join(Path::new(&position.file)));
        }
    }
    /// The source line `line` of this document, shown in the PDF.
    pub fn show_in_pdf(&mut self, id: TabId, line: u32) {
        let Some(job) = self.tabs.get(&id).and_then(|doc| doc.compile.clone()) else {
            return;
        };
        let Some(name) = self.document_file(id).and_then(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
        }) else {
            return;
        };
        let rects = job.pdf_at(&name, line);
        self.shell(id, &format!("highlightPdf({})", json!(rects)));
    }
    /// Stops the tab's compile and forgets its PDF, as when its document changes.
    pub fn reset_compile(&mut self, id: TabId) {
        if let Some(job) = self.tabs.get_mut(&id).and_then(|doc| doc.compile.take()) {
            job.cancel();
        }
        self.forget_compiled(id);
        self.compile_state(id, Value::Null);
    }
    /// Drops the tab's PDF and log from the page server.
    pub fn forget_compiled(&self, id: TabId) {
        if let Ok(mut files) = self.pdfs.lock() {
            files.remove(&format!("{id}.pdf"));
            files.remove(&format!("{id}.log"));
        }
    }
    fn compile_state(&self, id: TabId, state: Value) {
        self.shell_update(id, json!({ "compile": state }));
    }
    /// Saves the last compiled PDF through the runtime, which never overwrites an open
    /// document.
    pub fn save_pdf(&mut self, id: TabId) {
        let Some(doc) = self.tabs.get(&id) else {
            return;
        };
        let Some(job) = doc.compile.clone() else {
            return;
        };
        let has_pdf = self
            .pdfs
            .lock()
            .is_ok_and(|files| files.contains_key(&format!("{id}.pdf")));
        if !has_pdf {
            return;
        }
        let name = doc
            .document
            .label
            .as_deref()
            .unwrap_or("Untitled")
            .trim_end_matches(".tex")
            .to_owned();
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
        let saved = job.commit_pdf(target.clone());
        let _ = self.runtime.release_save_target(target);
        match saved {
            Ok(true) => self.notice(id, "PDF saved"),
            Ok(false) => self.notice(id, "PDF saved; the disk may not have kept it yet"),
            Err(error) => self.report(id, &error.message),
        }
    }
}

/// The last lines of a compiler log, for a failure the log parser could not place.
fn log_tail(log: &str) -> String {
    let lines: Vec<&str> = log.lines().filter(|line| !line.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(6)..].join("\n")
}
