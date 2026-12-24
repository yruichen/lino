use crate::{
    dispatch::{error, number, storage_error},
    DocumentRuntime,
};
use lino_application::ports::DiskVersion;
use lino_application::{
    compile::{
        CompileDiagnostic, CompileError, CompileOutcome, CompilePlace, CompileProfile,
        CompileRequest, ProjectSymbols, SyncIndex,
    },
    document_types::DocumentKind,
    jobs::{CompileJobLifecycle, CompileJobState, JobId},
    projects::{ProjectGeneration, ProjectId, RootFileRef},
};
use lino_document::{EditorEpoch, FileRef, SessionId, Snapshot};
use lino_protocol::{
    CompileDiagnosticSeverity, CompileJobState as WireState, CompileProfile as WireProfile,
    CompileStatus, CompileSymbols, ErrorCode, LabelNumber, PdfRect, SaveTarget, SourcePosition,
    WireError,
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, Weak,
    },
};

/// What an earlier build left, found when a project is opened again.
pub struct LastBuild {
    /// Absent while the project has never compiled to the end.
    pub pdf: Option<Vec<u8>>,
    pub written: std::time::SystemTime,
    pub stale: bool,
    /// The last run stopped at an error, so the PDF is from the run before it.
    pub failed: bool,
    pub profile: WireProfile,
    pub symbols: CompileSymbols,
    pub log: Option<String>,
    /// What that run said, unless a source changed since: its lines may have moved.
    pub diagnostics: Vec<lino_protocol::CompileDiagnostic>,
    pub positions: Option<PdfPositions>,
}

/// Where each source line was typeset in a PDF, and the other way round.
#[derive(Clone)]
pub struct PdfPositions(Arc<SyncIndex>);

impl PdfPositions {
    /// The source line typeset at a point of the PDF (PDF points from the page's corner).
    pub fn source_at(&self, page: u32, x: f64, y: f64) -> Option<SourcePosition> {
        let (file, line) = self.0.source_at(page, x, y)?;
        Some(SourcePosition {
            file: file.to_owned(),
            line,
        })
    }

    /// Where a project file's line was typeset; empty when it is not in the PDF.
    pub fn pdf_at(&self, file: &str, line: u32) -> Vec<PdfRect> {
        self.0
            .pdf_at(file, line)
            .into_iter()
            .map(|rect| PdfRect {
                page: rect.page,
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
            })
            .collect()
    }
}

/// Whether a TeX source in `folder`, or a folder below it, changed after `since`.
/// Hidden folders are skipped, and the search stops a few levels down.
fn changed_since(folder: &Path, since: std::time::SystemTime, depth: usize) -> bool {
    const SOURCES: [&str; 6] = ["tex", "bib", "sty", "cls", "bst", "ltx"];
    let Ok(entries) = std::fs::read_dir(folder) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let path = entry.path();
        let hidden = entry.file_name().to_string_lossy().starts_with('.');
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => {
                !hidden && depth < 4 && changed_since(&path, since, depth + 1)
            }
            Ok(_) => {
                path.extension()
                    .and_then(|extension| extension.to_str())
                    .is_some_and(|extension| {
                        SOURCES.contains(&extension.to_ascii_lowercase().as_str())
                    })
                    && entry
                        .metadata()
                        .and_then(|metadata| metadata.modified())
                        .is_ok_and(|modified| modified > since)
            }
            Err(_) => false,
        }
    })
}

/// The engine a main file names in `% !TEX program`, else the one asked for.
fn chosen_profile(main: &str, asked: WireProfile) -> CompileProfile {
    CompileProfile::from_magic_comment(main).unwrap_or(from_wire(asked))
}

const PROFILES: [(CompileProfile, WireProfile); 12] = [
    (CompileProfile::LatexmkXelatex, WireProfile::LatexmkXelatex),
    (
        CompileProfile::LatexmkLualatex,
        WireProfile::LatexmkLualatex,
    ),
    (
        CompileProfile::LatexmkPdflatex,
        WireProfile::LatexmkPdflatex,
    ),
    (
        CompileProfile::LatexmkDvipdfmx,
        WireProfile::LatexmkDvipdfmx,
    ),
    (CompileProfile::LatexmkDvips, WireProfile::LatexmkDvips),
    (CompileProfile::LatexmkPlatex, WireProfile::LatexmkPlatex),
    (CompileProfile::LatexmkUplatex, WireProfile::LatexmkUplatex),
    (CompileProfile::LatexmkPdftex, WireProfile::LatexmkPdftex),
    (CompileProfile::LatexmkXetex, WireProfile::LatexmkXetex),
    (CompileProfile::LatexmkLuatex, WireProfile::LatexmkLuatex),
    (CompileProfile::Tectonic, WireProfile::Tectonic),
    (CompileProfile::Context, WireProfile::Context),
];

fn from_wire(wire: WireProfile) -> CompileProfile {
    PROFILES
        .into_iter()
        .find(|(_, known)| *known == wire)
        .map(|(profile, _)| profile)
        .unwrap_or_default()
}

fn to_wire(profile: CompileProfile) -> WireProfile {
    PROFILES
        .into_iter()
        .find(|(known, _)| *known == profile)
        .map(|(_, wire)| wire)
        .unwrap_or(WireProfile::LatexmkXelatex)
}

/// The profile a preference or `% !TEX program` names, such as "lualatex" or "context".
pub fn profile_named(engine: &str) -> Option<WireProfile> {
    CompileProfile::from_engine(engine).map(to_wire)
}

#[derive(Default)]
pub(crate) struct Compiles {
    next: u64,
    next_project: u64,
    /// Each main file heads one project, whichever of its documents compiles it.
    projects: HashMap<PathBuf, ProjectId>,
    jobs: Vec<Weak<CompileJob>>,
    generations: HashMap<ProjectId, ProjectGeneration>,
    latest: HashMap<ProjectId, lino_application::compile::CompileOutput>,
}

pub struct CompileJob {
    id: JobId,
    runtime: Arc<DocumentRuntime>,
    request: CompileRequest,
    state: Mutex<CompileJobLifecycle>,
    cancelled: Arc<AtomicBool>,
    outcome: Mutex<Option<CompileOutcome>>,
    error: Mutex<Option<CompileError>>,
}

impl DocumentRuntime {
    pub fn begin_document_compile(
        self: &Arc<Self>,
        session: &str,
        epoch: &str,
        profile: WireProfile,
    ) -> Result<Arc<CompileJob>, WireError> {
        let session_id = SessionId(number(session)?);
        let expected_epoch = EditorEpoch(number(epoch)?);
        let info = self.info(session_id)?;
        if info.epoch != expected_epoch {
            return Err(error(ErrorCode::OldEpoch, "编辑视图已变化。", false));
        }
        let root_file =
            RootFileRef(info.file.ok_or_else(|| {
                error(ErrorCode::NotSaved, "LaTeX 文档必须先保存才能编译。", false)
            })?);
        let root = self.resources.path(root_file.0).map_err(storage_error)?;
        let (project_id, generation) = self.project_identity(&root)?;
        self.begin_compile(
            session,
            epoch,
            &project_id.0.to_string(),
            &generation.0.to_string(),
            &root_file.0 .0.to_string(),
            profile,
        )
    }

    /// Keeps LaTeX build files under `root` between compiles.
    pub fn configure_build_cache(&self, root: std::path::PathBuf) {
        self.compiler.configure_cache(root);
    }

    /// What an earlier run of Lino built for the main file `main`, with the engine it
    /// would compile with now; `stale` when a TeX source in its folder changed since.
    pub fn last_project_build(&self, main: &Path, preferred: WireProfile) -> Option<LastBuild> {
        let root = main.canonicalize().ok()?;
        let text = lino_adapters::project_files::read_text(&root)
            .map(|(_, text)| text)
            .unwrap_or_default();
        let profile = chosen_profile(&text, preferred);
        let last = self.compiler.last_build(&root, profile)?;
        let folder = root.parent()?;
        let report = last
            .report
            .filter(|report| !changed_since(folder, report.written, 0));
        let failed = report.as_ref().is_some_and(|report| {
            report.diagnostics.iter().any(|item| {
                item.severity == lino_application::compile::CompileDiagnosticSeverity::Error
            })
        });
        let written = match (&last.pdf, &report) {
            (Some((_, written)), _) => *written,
            // With no PDF, only an error that still stands is worth showing again.
            (None, Some(report)) if failed => report.written,
            (None, _) => return None,
        };
        let (log, diagnostics) = report
            .map(|report| (Some(report.log), report.diagnostics))
            .unwrap_or_default();
        Some(LastBuild {
            stale: failed || changed_since(folder, written, 0),
            failed,
            pdf: last.pdf.map(|(bytes, _)| bytes),
            written,
            profile: to_wire(profile),
            symbols: wire_symbols(&last.symbols),
            log,
            diagnostics: diagnostics.into_iter().map(wire_diagnostic).collect(),
            positions: last.sync.map(PdfPositions),
        })
    }

    /// Writes a compiled PDF to a target the user chose. Like an export, it never
    /// overwrites an open document; durability is reported as for saves.
    pub fn commit_pdf(&self, target: SaveTarget, pdf: &[u8]) -> Result<bool, WireError> {
        let _gate = self
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        self.validate_target(&target)?;
        let file = FileRef(number(&target.file_ref)?);
        if self.lock()?.references(file) {
            return Err(error(
                ErrorCode::Denied,
                "The PDF cannot overwrite an open document",
                false,
            ));
        }
        self.resources
            .commit_bytes(file, target.expected_version.map(DiskVersion), pdf)
            .map(|(_, durable)| durable)
            .map_err(storage_error)
    }

    /// Whether the program that builds with `profile`, latexmk for most, can be found
    /// now; it may be installed while Lino runs.
    pub fn latex_available(&self, profile: WireProfile) -> bool {
        self.compiler.is_available(from_wire(profile))
    }

    pub fn begin_compile(
        self: &Arc<Self>,
        session: &str,
        epoch: &str,
        project_id: &str,
        project_generation: &str,
        root_file_ref: &str,
        profile: WireProfile,
    ) -> Result<Arc<CompileJob>, WireError> {
        let session_id = SessionId(number(session)?);
        let expected_epoch = EditorEpoch(number(epoch)?);
        let project_id = ProjectId(number(project_id)?);
        let generation = ProjectGeneration(number(project_generation)?);
        let root_file = RootFileRef(FileRef(number(root_file_ref)?));
        let info = self.info(session_id)?;
        if info.epoch != expected_epoch {
            return Err(error(ErrorCode::OldEpoch, "编辑视图已变化。", false));
        }
        if info.kind != DocumentKind::Latex {
            return Err(error(
                ErrorCode::UnsupportedOperation,
                "This operation requires a LaTeX document.",
                false,
            ));
        }
        if info.file != Some(root_file.0) {
            return Err(error(
                ErrorCode::InvalidMessage,
                "编译 root 与当前文档不一致。",
                false,
            ));
        }
        let root = self.resources.path(root_file.0).map_err(storage_error)?;
        let place = CompilePlace {
            source_path: root
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            root,
            overlays: Vec::new(),
        };
        let profile = chosen_profile(info.snapshot.text(), profile);
        self.start_compile(
            (session_id, expected_epoch, root_file.0),
            info.snapshot,
            (project_id, generation, root_file),
            profile,
            place,
        )
    }

    /// Compiles the project `main` heads from one of its documents: the main file, with
    /// that document's text and every other open project file's in place of what is saved.
    pub fn begin_project_compile(
        self: &Arc<Self>,
        session: &str,
        epoch: &str,
        main: &Path,
        profile: WireProfile,
    ) -> Result<Arc<CompileJob>, WireError> {
        let session_id = SessionId(number(session)?);
        let expected_epoch = EditorEpoch(number(epoch)?);
        let info = self.info(session_id)?;
        if info.epoch != expected_epoch {
            return Err(error(ErrorCode::OldEpoch, "编辑视图已变化。", false));
        }
        if info.kind != DocumentKind::Latex {
            return Err(error(
                ErrorCode::UnsupportedOperation,
                "This operation requires a LaTeX document.",
                false,
            ));
        }
        let owner_file = info
            .file
            .ok_or_else(|| error(ErrorCode::NotSaved, "LaTeX 文档必须先保存才能编译。", false))?;
        let owner_path = self.resources.path(owner_file).map_err(storage_error)?;
        let root = main
            .canonicalize()
            .map_err(|failure| error(ErrorCode::NotFound, &failure.to_string(), false))?;
        let folder = root.parent().ok_or_else(|| {
            error(
                ErrorCode::InvalidMessage,
                "The main file has no folder",
                false,
            )
        })?;
        let source_path = crate::projects::relative(folder, &owner_path).ok_or_else(|| {
            error(
                ErrorCode::InvalidMessage,
                "This document is not in the main file's folder.",
                false,
            )
        })?;
        let mut overlays = Vec::new();
        let mut root_text = (owner_path == root).then(|| info.snapshot.clone());
        for (path, session, text) in self.open_texts(folder)? {
            if session == session_id {
                continue;
            }
            if path == root {
                root_text = Some(text.clone());
            }
            if let Some(relative) = crate::projects::relative(folder, &path) {
                overlays.push((relative, text));
            }
        }
        // The main file names the engine, whichever file asked for the compile.
        let profile = match root_text {
            Some(text) => chosen_profile(text.text(), profile),
            None => chosen_profile(
                &lino_adapters::project_files::read_text(&root)
                    .map(|(_, text)| text)
                    .unwrap_or_default(),
                profile,
            ),
        };
        let root_file = {
            let _gate = self
                .file_gate
                .lock()
                .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
            let (file, _) = self.resources.register(&root).map_err(storage_error)?;
            // The registration only names the main file; it is not kept for a closed file.
            self.release_unused_in_gate(Some(file));
            RootFileRef(file)
        };
        let (project_id, generation) = self.project_identity(&root)?;
        self.start_compile(
            (session_id, expected_epoch, owner_file),
            info.snapshot,
            (project_id, generation, root_file),
            profile,
            CompilePlace {
                root,
                source_path,
                overlays,
            },
        )
    }

    /// The project a main file heads, the same each time it compiles.
    fn project_identity(&self, root: &Path) -> Result<(ProjectId, ProjectGeneration), WireError> {
        let mut compiles = self
            .compiles
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "Compile registry poisoned", false))?;
        let project = if let Some(id) = compiles.projects.get(root) {
            *id
        } else {
            compiles.next_project = compiles.next_project.checked_add(1).ok_or_else(|| {
                error(
                    ErrorCode::ResourceLimit,
                    "Project identities exhausted",
                    false,
                )
            })?;
            let id = ProjectId(compiles.next_project);
            compiles.projects.insert(root.to_path_buf(), id);
            id
        };
        let generation = *compiles
            .generations
            .entry(project)
            .or_insert(ProjectGeneration(1));
        Ok((project, generation))
    }

    fn start_compile(
        self: &Arc<Self>,
        (session_id, expected_epoch, owner_file): (SessionId, EditorEpoch, FileRef),
        source: Snapshot,
        (project_id, generation, root_file): (ProjectId, ProjectGeneration, RootFileRef),
        profile: CompileProfile,
        place: CompilePlace,
    ) -> Result<Arc<CompileJob>, WireError> {
        let mut compiles = self
            .compiles
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "Compile registry poisoned", false))?;
        compiles
            .jobs
            .retain(|job| job.upgrade().is_some_and(|job| job.running()));
        if compiles.jobs.len() >= 4 {
            return Err(error(
                ErrorCode::Busy,
                "Four LaTeX compilations are already running.",
                true,
            ));
        }
        compiles
            .generations
            .entry(project_id)
            .and_modify(|current| {
                if generation > *current {
                    *current = generation;
                }
            })
            .or_insert(generation);
        compiles.next = compiles.next.checked_add(1).ok_or_else(|| {
            error(
                ErrorCode::ResourceLimit,
                "Compile identities exhausted",
                false,
            )
        })?;
        let job = Arc::new(CompileJob {
            id: JobId(compiles.next),
            runtime: self.clone(),
            request: CompileRequest::fixed_snapshot(
                JobId(compiles.next),
                session_id,
                expected_epoch,
                owner_file,
                project_id,
                root_file,
                generation,
                profile,
                source,
                place,
            ),
            state: Mutex::default(),
            cancelled: Arc::new(AtomicBool::new(false)),
            outcome: Mutex::default(),
            error: Mutex::default(),
        });
        compiles.jobs.push(Arc::downgrade(&job));
        Ok(job)
    }
}

impl CompileJob {
    pub fn request(&self) -> &CompileRequest {
        &self.request
    }

    pub fn running(&self) -> bool {
        self.state
            .lock()
            .map(|state| {
                !matches!(
                    state.state(),
                    CompileJobState::Succeeded
                        | CompileJobState::Failed
                        | CompileJobState::Cancelled
                )
            })
            .unwrap_or(false)
    }

    pub fn cancel(&self) -> bool {
        self.cancelled.store(true, Ordering::Release);
        self.state
            .lock()
            .map(|mut state| state.cancel())
            .unwrap_or(false)
    }

    /// Run one fixed snapshot. The host should call this away from the UI
    /// thread; all identity checks remain valid if the document changes while
    /// the compiler is running.
    pub fn run(&self) -> Result<(), WireError> {
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| error(ErrorCode::Internal, "Compile state poisoned", false))?;
            if !state.begin_preparing() {
                return Err(error(
                    ErrorCode::UnsupportedOperation,
                    "Compile job already started or cancelled.",
                    false,
                ));
            }
        }
        if self.cancelled.load(Ordering::Acquire) || !self.is_current().unwrap_or(false) {
            self.cancel();
            return Ok(());
        }
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| error(ErrorCode::Internal, "Compile state poisoned", false))?;
            if !state.begin_compiling() {
                return Ok(());
            }
        }
        let result = self
            .runtime
            .compiler
            .compile(&self.request, &self.cancelled);
        match result {
            Ok(outcome) => {
                let success = matches!(outcome, CompileOutcome::Succeeded(_));
                if let CompileOutcome::Succeeded(output) = &outcome {
                    if self.is_current().unwrap_or(false) {
                        self.runtime
                            .compiles
                            .lock()
                            .map_err(|_| {
                                error(ErrorCode::Internal, "Compile registry poisoned", false)
                            })?
                            .latest
                            .insert(self.request.project_id, output.clone());
                    }
                }
                *self
                    .outcome
                    .lock()
                    .map_err(|_| error(ErrorCode::Internal, "Compile result poisoned", false))? =
                    Some(outcome);
                self.state
                    .lock()
                    .map_err(|_| error(ErrorCode::Internal, "Compile state poisoned", false))?
                    .finish(success);
            }
            Err(compile_error) => {
                if matches!(compile_error, CompileError::Cancelled) {
                    self.cancel();
                } else {
                    *self.error.lock().map_err(|_| {
                        error(ErrorCode::Internal, "Compile error poisoned", false)
                    })? = Some(compile_error);
                    self.state
                        .lock()
                        .map_err(|_| error(ErrorCode::Internal, "Compile state poisoned", false))?
                        .finish(false);
                }
            }
        }
        Ok(())
    }

    pub fn status(&self) -> Result<CompileStatus, WireError> {
        let state = self
            .state
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "Compile state poisoned", false))?
            .state();
        let outcome = self
            .outcome
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "Compile result poisoned", false))?;
        let error_value = self
            .error
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "Compile error poisoned", false))?;
        let latest = self
            .runtime
            .compiles
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "Compile registry poisoned", false))?
            .latest
            .get(&self.request.project_id)
            .cloned();
        let (artifact_ref, compiler, log, diagnostics) = match outcome.as_ref() {
            Some(CompileOutcome::Succeeded(output)) if self.is_current().unwrap_or(false) => (
                Some(output.artifact.0.to_string()),
                Some(output.compiler.clone()),
                Some(output.log.clone()),
                output.diagnostics.clone(),
            ),
            Some(CompileOutcome::Succeeded(_)) => latest
                .as_ref()
                .map(|output| {
                    (
                        Some(output.artifact.0.to_string()),
                        Some(output.compiler.clone()),
                        Some(output.log.clone()),
                        output.diagnostics.clone(),
                    )
                })
                .unwrap_or_else(|| (None, None, None, Vec::new())),
            Some(CompileOutcome::Failed {
                log, diagnostics, ..
            }) => (
                latest.as_ref().map(|output| output.artifact.0.to_string()),
                latest.as_ref().map(|output| output.compiler.clone()),
                Some(log.clone()),
                diagnostics.clone(),
            ),
            None => (
                latest.as_ref().map(|output| output.artifact.0.to_string()),
                latest.as_ref().map(|output| output.compiler.clone()),
                error_value.as_ref().map(compile_error_message),
                Vec::new(),
            ),
        };
        Ok(CompileStatus {
            job_id: self.id.0.to_string(),
            session_id: self.request.owner_session.0.to_string(),
            project_id: self.request.project_id.0.to_string(),
            root_file_ref: self.request.root_file.0 .0.to_string(),
            source_revision: self.request.source_revision.value().to_string(),
            project_generation: self.request.project_generation.0.to_string(),
            profile: to_wire(self.request.profile),
            state: wire_state(state),
            artifact_ref,
            stale: !self.is_current().unwrap_or(false) || state == CompileJobState::Failed,
            compiler,
            log,
            diagnostics: diagnostics.into_iter().map(wire_diagnostic).collect(),
        })
    }

    pub fn pdf(&self) -> Result<Vec<u8>, WireError> {
        let outcome = self
            .outcome
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "Compile result poisoned", false))?;
        match outcome.as_ref() {
            Some(CompileOutcome::Succeeded(output)) if self.is_current().unwrap_or(false) => {
                Ok(output.pdf.clone())
            }
            _ => self
                .runtime
                .compiles
                .lock()
                .map_err(|_| error(ErrorCode::Internal, "Compile registry poisoned", false))?
                .latest
                .get(&self.request.project_id)
                .map(|output| output.pdf.clone())
                .ok_or_else(|| error(ErrorCode::NotFound, "PDF artifact is not available.", false)),
        }
    }

    /// Where the PDF this job shows was typeset from: its own, or the project's last
    /// successful one when it failed or is out of date.
    pub fn positions(&self) -> Option<PdfPositions> {
        let outcome = self.outcome.lock().ok()?;
        let sync = match outcome.as_ref() {
            Some(CompileOutcome::Succeeded(output)) if self.is_current().unwrap_or(false) => {
                output.sync.clone()
            }
            _ => self
                .runtime
                .compiles
                .lock()
                .ok()?
                .latest
                .get(&self.request.project_id)
                .and_then(|output| output.sync.clone()),
        };
        sync.map(PdfPositions)
    }

    /// Labels and citation keys this compile found, whether or not it succeeded.
    pub fn symbols(&self) -> CompileSymbols {
        let outcome = self.outcome.lock().ok();
        let symbols = match outcome.as_deref() {
            Some(Some(CompileOutcome::Succeeded(output))) => Some(&output.symbols),
            Some(Some(CompileOutcome::Failed { symbols, .. })) => Some(symbols),
            _ => None,
        };
        symbols.map(wire_symbols).unwrap_or_default()
    }

    fn is_current(&self) -> Result<bool, WireError> {
        let info = self.runtime.info(self.request.owner_session)?;
        Ok(info.epoch == self.request.owner_epoch
            && info.kind == DocumentKind::Latex
            && info.file == Some(self.request.owner_file)
            && info.snapshot.revision() == self.request.source_revision
            && self
                .runtime
                .compiles
                .lock()
                .map_err(|_| error(ErrorCode::Internal, "Compile registry poisoned", false))?
                .generations
                .get(&self.request.project_id)
                == Some(&self.request.project_generation))
    }
}

fn wire_state(state: CompileJobState) -> WireState {
    match state {
        CompileJobState::Queued => WireState::Queued,
        CompileJobState::Preparing => WireState::Preparing,
        CompileJobState::Compiling => WireState::Compiling,
        CompileJobState::Succeeded => WireState::Succeeded,
        CompileJobState::Failed => WireState::Failed,
        CompileJobState::Cancelled => WireState::Cancelled,
    }
}

fn wire_diagnostic(value: CompileDiagnostic) -> lino_protocol::CompileDiagnostic {
    lino_protocol::CompileDiagnostic {
        file: value.file,
        line: value.line,
        column: value.column,
        severity: match value.severity {
            lino_application::compile::CompileDiagnosticSeverity::Error => {
                CompileDiagnosticSeverity::Error
            }
            lino_application::compile::CompileDiagnosticSeverity::Warning => {
                CompileDiagnosticSeverity::Warning
            }
            lino_application::compile::CompileDiagnosticSeverity::Info => {
                CompileDiagnosticSeverity::Info
            }
        },
        message: value.message,
    }
}

fn compile_error_message(value: &CompileError) -> String {
    match value {
        CompileError::CompilerUnavailable(program) => format!("{program} is not available"),
        CompileError::Cancelled => "Compilation cancelled".into(),
        CompileError::TimedOut => "Compilation timed out".into(),
        CompileError::OutputLimit => "Compilation output exceeded the limit".into(),
        CompileError::Io(message) => message.clone(),
    }
}

fn wire_symbols(symbols: &ProjectSymbols) -> CompileSymbols {
    CompileSymbols {
        labels: symbols.labels.clone(),
        citations: symbols.citations.clone(),
        numbers: symbols
            .numbers
            .iter()
            .map(|(label, number)| LabelNumber {
                label: label.clone(),
                number: number.clone(),
            })
            .collect(),
    }
}
