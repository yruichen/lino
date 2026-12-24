//! LaTeX compiles with latexmk and the engine the user chose, or with Tectonic or
//! ConTeXt, which rerun by themselves. Each project builds in a
//! copy of its folder, never in the folder itself; with a cache configured, the copy and
//! the engine's output are kept per project, so a recompile copies only changed files and
//! latexmk reruns only what they affect. The build also yields SyncTeX positions and the
//! labels and citation keys completion offers.
mod log;
mod symbols;
mod synctex;
mod toolchain;

use lino_application::{
    compile::{
        CachedBuild, CachedReport, CompileDiagnostic, CompileDiagnosticSeverity, CompileError,
        CompileOutcome, CompileOutput, CompileProfile, CompileRequest, SyncIndex,
    },
    ports::CompilerPort,
};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    process::{Child, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, TryLockError,
    },
    thread,
    time::{Duration, Instant, SystemTime},
};
use tempfile::TempDir;

const MAX_PROJECT_FILES: usize = 10_000;
const MAX_PROJECT_BYTES: u64 = 256 * 1024 * 1024;
const MAX_LOG_BYTES: usize = 4 * 1024 * 1024;
const MAX_SYNC_BYTES: u64 = 64 * 1024 * 1024;
const MAX_COMPILE_TIME: Duration = Duration::from_secs(10 * 60);
/// Build folders kept in the cache; the least recently used go first.
const MAX_CACHED_PROJECTS: usize = 24;

pub struct LatexCompiler {
    next_artifact: AtomicU64,
    cache: Mutex<Option<PathBuf>>,
    /// One compile at a time per build folder; a newer one waits while a cancelled one stops.
    gates: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
}

/// Where one compile works: the project's copy and the engine's output beside it.
struct Workspace {
    /// Where every project's builds live; never mirrored, though it may sit in a project.
    builds: PathBuf,
    folder: PathBuf,
    source: PathBuf,
    output: PathBuf,
    /// Without a cache, everything goes when the compile ends.
    _temporary: Option<TempDir>,
}

impl Default for LatexCompiler {
    fn default() -> Self {
        Self::new()
    }
}

impl LatexCompiler {
    pub fn new() -> Self {
        Self {
            next_artifact: AtomicU64::new(1),
            cache: Mutex::new(None),
            gates: Mutex::default(),
        }
    }

    fn next_artifact(&self) -> Result<lino_application::compile::ArtifactRef, CompileError> {
        self.next_artifact
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |value| {
                value.checked_add(1)
            })
            .map(lino_application::compile::ArtifactRef)
            .map_err(|_| CompileError::OutputLimit)
    }

    /// The cache folder that keeps `project`'s builds, named for its path.
    fn cached_folder(cache: &Path, project: &Path) -> PathBuf {
        let project = project
            .canonicalize()
            .unwrap_or_else(|_| project.to_owned());
        let key = blake3::hash(project.to_string_lossy().as_bytes()).to_hex();
        cache.join(&key.as_str()[..16])
    }

    fn workspace(
        &self,
        project: &Path,
        profile: CompileProfile,
    ) -> Result<Workspace, CompileError> {
        let cache = self.cache.lock().ok().and_then(|cache| cache.clone());
        let (folder, temporary) = match cache.clone() {
            Some(cache) => {
                let folder = Self::cached_folder(&cache, project);
                fs::create_dir_all(&folder).map_err(map_io)?;
                // The marker's time orders folders for pruning.
                fs::write(folder.join("used"), []).map_err(map_io)?;
                self.prune(&cache, &folder);
                (folder, None)
            }
            None => {
                let temporary = TempDir::new().map_err(map_io)?;
                (temporary.path().to_owned(), Some(temporary))
            }
        };
        // Engines write different auxiliary files; each keeps its own.
        let output = folder.join(format!("out-{}", profile.engine()));
        let source = folder.join("src");
        fs::create_dir_all(&output).map_err(map_io)?;
        fs::create_dir_all(&source).map_err(map_io)?;
        let builds = cache.unwrap_or_else(|| folder.clone());
        Ok(Workspace {
            builds: builds.canonicalize().map_err(map_io)?,
            folder: folder.canonicalize().map_err(map_io)?,
            source: source.canonicalize().map_err(map_io)?,
            output: output.canonicalize().map_err(map_io)?,
            _temporary: temporary,
        })
    }

    fn gate(&self, folder: &Path) -> Arc<Mutex<()>> {
        self.gates
            .lock()
            .map(|mut gates| gates.entry(folder.to_owned()).or_default().clone())
            .unwrap_or_default()
    }

    /// Removes the least recently used build folders beyond the limit, never one in use.
    fn prune(&self, cache: &Path, keep: &Path) {
        let Ok(entries) = fs::read_dir(cache) else {
            return;
        };
        let mut folders: Vec<(SystemTime, PathBuf)> = entries
            .flatten()
            .map(|entry| entry.path())
            // Only folders this cache made: sixteen hexadecimal digits.
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| {
                        name.len() == 16 && name.bytes().all(|byte| byte.is_ascii_hexdigit())
                    })
            })
            .map(|path| {
                let used = fs::metadata(path.join("used"))
                    .and_then(|metadata| metadata.modified())
                    .unwrap_or(SystemTime::UNIX_EPOCH);
                (used, path)
            })
            .collect();
        if folders.len() <= MAX_CACHED_PROJECTS {
            return;
        }
        folders.sort();
        let excess = folders.len() - MAX_CACHED_PROJECTS;
        for (_, path) in folders.into_iter().take(excess) {
            if path == keep {
                continue;
            }
            let gate = self.gate(&path.canonicalize().unwrap_or_else(|_| path.clone()));
            let idle = gate.try_lock();
            if idle.is_ok() {
                let _ = fs::remove_dir_all(&path);
            }
            drop(idle);
        }
    }
}

/// latexmk's `-pdfdvi` runs `dvipdf`, Ghostscript's, which can't place the images
/// graphicx's dvipdfmx driver writes; dvipdfmx itself can.
const DVIPDFMX: &str = "$dvipdf = q/dvipdfmx %O -o %D %S/";

/// Stops a compile and every program it started (the engine, BibTeX, the PDF driver).
fn stop(child: &mut Child) {
    #[cfg(unix)]
    if let Ok(group) = i32::try_from(child.id()) {
        // The compile leads its own group (see where it starts), so the group is its id.
        unsafe { libc::kill(-group, libc::SIGKILL) };
    }
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// What latexmk is told for each engine. The DVI routes and the plain TeX engines reuse
/// latexmk's own rules with the engine's command in place of LaTeX's; pLaTeX and upLaTeX
/// also take the bibliography and index programs made for Japanese.
fn latexmk_arguments(profile: CompileProfile) -> &'static [&'static str] {
    match profile {
        CompileProfile::LatexmkLualatex => &["-lualatex"],
        CompileProfile::LatexmkPdflatex => &["-pdf"],
        CompileProfile::LatexmkDvipdfmx => &["-pdfdvi", "-e", DVIPDFMX],
        CompileProfile::LatexmkDvips => &["-pdfps"],
        CompileProfile::LatexmkPlatex => &[
            "-pdfdvi",
            "-latex=platex %O %S",
            "-e",
            DVIPDFMX,
            "-e",
            "$bibtex = q/pbibtex %O %S/; $makeindex = q/mendex %O -o %D %S/",
        ],
        CompileProfile::LatexmkUplatex => &[
            "-pdfdvi",
            "-latex=uplatex %O %S",
            "-e",
            DVIPDFMX,
            "-e",
            "$bibtex = q/upbibtex %O %S/; $makeindex = q/upmendex %O -o %D %S/",
        ],
        CompileProfile::LatexmkPdftex => &["-pdf", "-pdflatex=pdftex %O %S"],
        CompileProfile::LatexmkXetex => &["-xelatex", "-xelatex=xetex %O %S"],
        CompileProfile::LatexmkLuatex => &["-lualatex", "-lualatex=luatex %O %S"],
        CompileProfile::LatexmkXelatex | CompileProfile::Tectonic | CompileProfile::Context => {
            &["-xelatex"]
        }
    }
}

/// Tectonic keeps its log and SyncTeX file; `--untrusted` turns shell escape off.
fn tectonic_arguments() -> [&'static str; 5] {
    [
        "--synctex",
        "--keep-logs",
        "--untrusted",
        "--chatter",
        "minimal",
    ]
}

fn context_arguments() -> [&'static str; 2] {
    ["--nonstopmode", "--synctex=-1"]
}

impl CompilerPort for LatexCompiler {
    fn is_available(&self, profile: CompileProfile) -> bool {
        let Some(mut command) = toolchain::tool(profile.driver()) else {
            return false;
        };
        command
            .arg(if profile == CompileProfile::Context {
                "--version"
            } else {
                "-version"
            })
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }

    fn configure_cache(&self, root: PathBuf) {
        if let Ok(mut cache) = self.cache.lock() {
            *cache = Some(root);
        }
    }

    fn last_build(&self, root: &Path, profile: CompileProfile) -> Option<CachedBuild> {
        let cache = self.cache.lock().ok()?.clone()?;
        // TeX named the build copy by its real path, which positions and messages carry.
        let folder = Self::cached_folder(&cache, root.parent()?)
            .canonicalize()
            .ok()?;
        let source = folder.join("src");
        let output = folder.join(format!("out-{}", profile.engine()));
        let file = |extension: &str| {
            root.file_name()
                .map(|name| output.join(Path::new(name).with_extension(extension)))
        };
        let modified = |path: &Path| fs::metadata(path).and_then(|metadata| metadata.modified());
        let pdf = file("pdf").and_then(|path| {
            let written = modified(&path).ok()?;
            let bytes = fs::read(&path).ok()?;
            bytes.starts_with(b"%PDF-").then_some((bytes, written))
        });
        let report = file("log").and_then(|path| {
            let written = modified(&path).ok()?;
            let log = read_log(&path).ok()?;
            let diagnostics = project_diagnostics(&log, &source);
            Some(CachedReport {
                log,
                written,
                diagnostics,
            })
        });
        if pdf.is_none() && report.is_none() {
            return None;
        }
        Some(CachedBuild {
            pdf,
            report,
            sync: file("synctex").and_then(|path| read_sync(&path, &source)),
            symbols: symbols::collect(&output, &[]),
        })
    }

    fn compile(
        &self,
        request: &CompileRequest,
        cancelled: &AtomicBool,
    ) -> Result<CompileOutcome, CompileError> {
        if cancelled.load(Ordering::Relaxed) {
            return Err(CompileError::Cancelled);
        }

        let root = &request.place.root;
        let root_name = root
            .file_name()
            .ok_or_else(|| CompileError::Io("LaTeX root has no filename".into()))?
            .to_owned();
        let project = root
            .parent()
            .ok_or_else(|| CompileError::Io("LaTeX root has no parent directory".into()))?;
        let workspace = self.workspace(project, request.profile)?;
        let gate = self.gate(&workspace.folder);
        let _building = loop {
            match gate.try_lock() {
                Ok(guard) => break guard,
                Err(TryLockError::Poisoned(poisoned)) => break poisoned.into_inner(),
                Err(TryLockError::WouldBlock) => {
                    if cancelled.load(Ordering::Relaxed) {
                        return Err(CompileError::Cancelled);
                    }
                    thread::sleep(Duration::from_millis(40));
                }
            }
        };

        let mut copied = Copied::default();
        let project = project.canonicalize().map_err(map_io)?;
        mirror(
            &project,
            &workspace.source,
            Path::new(""),
            &workspace.builds,
            &mut copied,
        )
        .map_err(map_io)?;
        remove_stale(&workspace.source, Path::new(""), &copied.seen).map_err(map_io)?;
        // `\include{chapters/one}` writes `chapters/one.aux` in the output folder, which
        // TeX can't do unless the folder is there.
        mirror_folders(&workspace.source, &workspace.output, Path::new("")).map_err(map_io)?;
        // Open documents compile as they are in the editor, saved or not.
        let place = &request.place;
        for (relative, text) in std::iter::once((&place.source_path, &request.source))
            .chain(place.overlays.iter().map(|(path, text)| (path, text)))
        {
            let target = workspace.source.join(inside(relative)?);
            if let Some(folder) = target.parent() {
                fs::create_dir_all(folder).map_err(map_io)?;
            }
            fs::write(target, text.text()).map_err(map_io)?;
        }

        let console_path = workspace.output.join("lino-latexmk.log");
        let console = File::create(&console_path).map_err(map_io)?;
        let console_errors = console.try_clone().map_err(map_io)?;
        let root_name = root_name.to_string_lossy().into_owned();
        let started = SystemTime::now();
        let driver = request.profile.driver();
        let mut command =
            toolchain::tool(driver).ok_or(CompileError::CompilerUnavailable(driver))?;
        match request.profile {
            CompileProfile::Tectonic => {
                command
                    .args(tectonic_arguments())
                    .arg("--outdir")
                    .arg(&workspace.output)
                    .arg(&root_name)
                    .current_dir(&workspace.source);
            }
            CompileProfile::Context => {
                // ConTeXt writes beside where it runs and finds the file only by its full path.
                command
                    .args(context_arguments())
                    .arg(format!("--path={}", workspace.source.display()))
                    .arg(workspace.source.join(&root_name))
                    .current_dir(&workspace.output);
            }
            profile => {
                command
                    .args(latexmk_arguments(profile))
                    .args([
                        "-synctex=-1",
                        "-interaction=nonstopmode",
                        "-halt-on-error",
                        "-file-line-error",
                        // The distribution's short list of safe programs only, such as
                        // the ones that convert EPS figures or measure PNGs for dvipdfmx.
                        "-shell-restricted",
                    ])
                    .arg(format!("-outdir={}", workspace.output.display()))
                    .arg(&root_name)
                    .current_dir(&workspace.source);
            }
        }
        // latexmk runs the engine as a process of its own: the compile gets a group of its
        // own, so stopping it stops the engine too, not just latexmk, and an engine left
        // behind can't write into the folder the next compile uses.
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let mut child = command
            // Unwrapped log lines keep each message whole for the diagnostics.
            .env("max_print_line", "10000")
            .env("error_line", "254")
            .env("half_error_line", "238")
            .stdin(Stdio::null())
            .stdout(Stdio::from(console))
            .stderr(Stdio::from(console_errors))
            .spawn()
            .map_err(|error| match error.kind() {
                io::ErrorKind::NotFound => CompileError::CompilerUnavailable(driver),
                _ => map_io(error),
            })?;

        let clock = Instant::now();
        loop {
            if cancelled.load(Ordering::Relaxed) {
                stop(&mut child);
                return Err(CompileError::Cancelled);
            }
            if clock.elapsed() >= MAX_COMPILE_TIME {
                stop(&mut child);
                return Err(CompileError::TimedOut);
            }
            if child.try_wait().map_err(map_io)?.is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(40));
        }
        let status = child.wait().map_err(map_io)?;

        let stem = Path::new(&root_name).with_extension("");
        let output = |extension: &str| workspace.output.join(stem.with_extension(extension));
        // TeX's own log when this run wrote one; latexmk's when it stopped before the engine.
        let tex_log = output("log");
        let fresh = fs::metadata(&tex_log)
            .and_then(|metadata| metadata.modified())
            .is_ok_and(|modified| modified >= started);
        let mut log = read_log(if fresh || status.success() {
            &tex_log
        } else {
            &console_path
        })
        .or_else(|_| read_log(&console_path))?;
        let mut diagnostics = project_diagnostics(&log, &workspace.source);
        // With nothing changed since a failed run, latexmk doesn't run TeX again and only
        // says that it failed before: the error is in the log TeX left then.
        if !fresh && !status.success() && !has_error(&diagnostics) {
            if let Ok(earlier) = read_log(&tex_log) {
                let found = project_diagnostics(&earlier, &workspace.source);
                if has_error(&found) {
                    log = earlier;
                    diagnostics = found;
                }
            }
        }
        let symbols = symbols::collect(&workspace.output, &copied.bibliographies);
        let pdf = fs::read(output("pdf")).ok();
        let valid_pdf = pdf
            .as_deref()
            .is_some_and(|bytes| bytes.starts_with(b"%PDF-"));
        if !status.success() || !valid_pdf {
            return Ok(CompileOutcome::Failed {
                log,
                diagnostics,
                symbols,
            });
        }
        let sync = read_sync(&output("synctex"), &workspace.source);

        Ok(CompileOutcome::Succeeded(CompileOutput {
            artifact: self.next_artifact()?,
            pdf: pdf.expect("validated PDF is present"),
            log,
            diagnostics,
            compiler: match request.profile.driver() {
                "latexmk" => format!("latexmk + {}", request.profile.engine()),
                driver => driver.to_owned(),
            },
            sync,
            symbols,
        }))
    }
}

fn map_io(error: io::Error) -> CompileError {
    CompileError::Io(error.to_string())
}

/// The messages of a log. ConTeXt names files by their full path in the build copy
/// `source`; the project names them from its own folder.
fn project_diagnostics(log: &str, source: &Path) -> Vec<CompileDiagnostic> {
    let mut diagnostics = log::parse(log);
    for diagnostic in &mut diagnostics {
        if let Some(file) = &diagnostic.file {
            if let Ok(relative) = Path::new(file).strip_prefix(source) {
                diagnostic.file = Some(format!("./{}", relative.display()));
            }
        }
    }
    // A run that stopped at an error never got to the bibliography or to later labels, so
    // what it calls undefined may well be there; the next full run says.
    if has_error(&diagnostics) {
        diagnostics.retain(|item| {
            item.severity == CompileDiagnosticSeverity::Error
                || !(item.message.starts_with("Citation ")
                    || item.message.starts_with("Reference "))
        });
    }
    diagnostics
}

fn has_error(diagnostics: &[CompileDiagnostic]) -> bool {
    diagnostics
        .iter()
        .any(|item| item.severity == CompileDiagnosticSeverity::Error)
}

fn read_sync(path: &Path, source: &Path) -> Option<Arc<SyncIndex>> {
    let size = fs::metadata(path).ok()?.len();
    if size > MAX_SYNC_BYTES {
        return None;
    }
    let text = fs::read_to_string(path).ok()?;
    Some(Arc::new(synctex::parse(&text, &source.to_string_lossy())))
}

fn read_log(path: &Path) -> Result<String, CompileError> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(map_io)?
        .take(MAX_LOG_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(map_io)?;
    if bytes.len() > MAX_LOG_BYTES {
        return Err(CompileError::OutputLimit);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// What a mirror pass saw: every project file by relative path, and the bibliographies.
#[derive(Default)]
struct Copied {
    files: usize,
    bytes: u64,
    seen: std::collections::HashSet<PathBuf>,
    bibliographies: Vec<PathBuf>,
}

/// A path relative to the project folder that stays inside it.
fn inside(relative: &str) -> Result<&Path, CompileError> {
    let path = Path::new(relative);
    if relative.is_empty()
        || !path
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
    {
        return Err(CompileError::Io(format!(
            "{relative} is not inside the project folder"
        )));
    }
    Ok(path)
}

/// Brings the build's copy of the project up to date, copying only files whose size or
/// time changed. Hidden folders such as `.git` are left out; TeX never reads them. So is
/// the build cache when it sits inside the project, or the copy would hold itself.
/// `source` and `builds` are canonical.
/// Makes each folder under `source` under `target` too.
fn mirror_folders(source: &Path, target: &Path, relative: &Path) -> io::Result<()> {
    for entry in fs::read_dir(source.join(relative))? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            let path = relative.join(entry.file_name());
            fs::create_dir_all(target.join(&path))?;
            mirror_folders(source, target, &path)?;
        }
    }
    Ok(())
}

fn mirror(
    source: &Path,
    target: &Path,
    relative: &Path,
    builds: &Path,
    copied: &mut Copied,
) -> io::Result<()> {
    fs::create_dir_all(target.join(relative))?;
    for entry in fs::read_dir(source.join(relative))? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let name = entry.file_name();
        let path = relative.join(&name);
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            if !name.to_string_lossy().starts_with('.') && source.join(&path) != builds {
                mirror(source, target, &path, builds, copied)?;
            }
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        copied.files += 1;
        if copied.files > MAX_PROJECT_FILES {
            return Err(io::Error::other("LaTeX project has too many files"));
        }
        let metadata = entry.metadata()?;
        copied.bytes = copied.bytes.saturating_add(metadata.len());
        if copied.bytes > MAX_PROJECT_BYTES {
            return Err(io::Error::other("LaTeX project is too large"));
        }
        let to = target.join(&path);
        if path.extension().is_some_and(|extension| extension == "bib") {
            copied.bibliographies.push(to.clone());
        }
        copied.seen.insert(path);
        let current = fs::metadata(&to).ok();
        let modified = metadata.modified().ok();
        if current.is_some_and(|current| {
            current.len() == metadata.len() && current.modified().ok() == modified
        }) {
            continue;
        }
        fs::copy(entry.path(), &to)?;
        if let Some(modified) = modified {
            File::options()
                .write(true)
                .open(&to)?
                .set_modified(modified)?;
        }
    }
    Ok(())
}

/// Removes files from the build's copy that the project no longer has.
fn remove_stale(
    target: &Path,
    relative: &Path,
    seen: &std::collections::HashSet<PathBuf>,
) -> io::Result<()> {
    for entry in fs::read_dir(target.join(relative))? {
        let entry = entry?;
        let path = relative.join(entry.file_name());
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            remove_stale(target, &path, seen)?;
        } else if !seen.contains(&path) {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reopened_project_finds_its_last_pdf_warnings_and_label_numbers() {
        let project = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        let main = project.path().join("main.tex");
        fs::write(&main, "x").unwrap();
        let compiler = LatexCompiler::new();
        compiler.configure_cache(cache.path().to_owned());
        assert!(compiler
            .last_build(&main, CompileProfile::LatexmkXelatex)
            .is_none());
        let output = LatexCompiler::cached_folder(cache.path(), project.path()).join("out-xelatex");
        fs::create_dir_all(output.join("chapters")).unwrap();
        fs::write(output.join("main.pdf"), b"%PDF-1.7").unwrap();
        fs::write(
            output.join("chapters/one.aux"),
            "\\newlabel{tab:one}{{3.1}{5}{Caption}{table.3.1}{}}\n",
        )
        .unwrap();
        fs::write(
            output.join("main.log"),
            "LaTeX Warning: Citation `gone' on page 1 undefined on input line 8.\n",
        )
        .unwrap();
        let last = compiler
            .last_build(&main, CompileProfile::LatexmkXelatex)
            .unwrap();
        assert_eq!(last.pdf.unwrap().0, b"%PDF-1.7");
        assert_eq!(
            last.symbols.numbers,
            [("tab:one".to_owned(), "3.1".to_owned())]
        );
        let report = last.report.unwrap();
        assert_eq!(report.diagnostics.len(), 1);
        assert!(report.diagnostics[0].message.contains("gone"));

        // A run stopped by an error, with no PDF yet: the error, and not what TeX called
        // undefined before it could look.
        fs::remove_file(output.join("main.pdf")).unwrap();
        fs::write(
            output.join("main.log"),
            "LaTeX Warning: Citation `there' on page 1 undefined on input line 3.\n./main.tex:6: Undefined control sequence.\nl.6 \\oops\n",
        )
        .unwrap();
        let last = compiler
            .last_build(&main, CompileProfile::LatexmkXelatex)
            .unwrap();
        assert!(last.pdf.is_none());
        let messages: Vec<_> = last
            .report
            .unwrap()
            .diagnostics
            .into_iter()
            .map(|item| item.message)
            .collect();
        assert_eq!(messages, ["Undefined control sequence \\oops"]);
    }

    #[test]
    fn a_build_cache_inside_the_project_is_not_mirrored_into_itself() {
        let project = tempfile::tempdir().unwrap();
        let project = project.path().canonicalize().unwrap();
        fs::write(project.join("main.tex"), "x").unwrap();
        fs::create_dir_all(project.join("chapters")).unwrap();
        fs::write(project.join("chapters/one.tex"), "y").unwrap();
        let builds = project.join("data/LaTeX Builds");
        let source = builds.join("0123456789abcdef/src");
        fs::create_dir_all(&source).unwrap();
        let mut copied = Copied::default();
        mirror(&project, &source, Path::new(""), &builds, &mut copied).unwrap();
        assert!(source.join("main.tex").is_file());
        assert!(source.join("chapters/one.tex").is_file());
        assert!(source.join("data").is_dir());
        assert!(!source.join("data/LaTeX Builds").exists());
        assert_eq!(copied.files, 2);
    }

    /// A one-pixel PNG.
    const DOT_PNG: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
        0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0b, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60,
        0x00, 0x02, 0x00, 0x00, 0x05, 0x00, 0x01, 0x7a, 0x5e, 0xab, 0x3f, 0x00, 0x00, 0x00, 0x00,
        0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];

    /// The programs each profile needs beyond its driver; a computer without them skips it.
    fn programs(profile: CompileProfile) -> &'static [&'static str] {
        match profile {
            CompileProfile::LatexmkXelatex => &["xelatex"],
            CompileProfile::LatexmkLualatex => &["lualatex"],
            CompileProfile::LatexmkPdflatex => &["pdflatex"],
            CompileProfile::LatexmkDvipdfmx => &["latex", "dvipdfmx"],
            CompileProfile::LatexmkDvips => &["latex", "dvips", "ps2pdf"],
            CompileProfile::LatexmkPlatex => &["platex", "pbibtex", "dvipdfmx"],
            CompileProfile::LatexmkUplatex => &["uplatex", "upbibtex", "dvipdfmx"],
            CompileProfile::LatexmkPdftex => &["pdftex"],
            CompileProfile::LatexmkXetex => &["xetex"],
            CompileProfile::LatexmkLuatex => &["luatex"],
            CompileProfile::Tectonic | CompileProfile::Context => &[],
        }
    }

    /// A small document in each family's own form, and one with an error on line 3.
    fn documents(profile: CompileProfile) -> (&'static str, &'static str) {
        match profile {
            CompileProfile::LatexmkPlatex | CompileProfile::LatexmkUplatex => (
                "\\documentclass[dvipdfmx]{jsarticle}\n\\usepackage{graphicx}\n\\begin{document}\n日本語の文書 \\cite{k}。\\includegraphics{figures/dot.png}\n\\include{chapters/one}\n\\bibliographystyle{jplain}\n\\bibliography{refs}\n\\end{document}\n",
                "\\documentclass{jsarticle}\n\\begin{document}\n\\undefinedthing\n\\end{document}\n",
            ),
            CompileProfile::LatexmkPdftex
            | CompileProfile::LatexmkXetex
            | CompileProfile::LatexmkLuatex => (
                "Hello plain \\TeX.\n\n\\input chapter\n\\bye\n",
                "Hello.\n\n\\undefinedthing\n\\bye\n",
            ),
            CompileProfile::Context => (
                "\\starttext\n\\startsection[title=Hello]\nHello Con\\TeX t.\n\\stopsection\n\\stoptext\n",
                "\\starttext\nHello.\n\\undefinedthing\n\\stoptext\n",
            ),
            // dvips places EPS figures, not PNGs; dvipdfmx needs its graphicx driver named.
            CompileProfile::LatexmkDvips => (
                "\\documentclass{article}\n\\begin{document}\nHello \\cite{k}, see \\ref{s}.\n\\section{One}\\label{s}\n\\input{chapter}\n\\include{chapters/one}\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n",
                "\\documentclass{article}\n\\begin{document}\n\\undefinedthing\n\\end{document}\n",
            ),
            CompileProfile::LatexmkDvipdfmx => (
                "\\documentclass[dvipdfmx]{article}\n\\usepackage{graphicx}\n\\begin{document}\nHello \\cite{k}, see \\ref{s}.\n\\section{One}\\label{s}\n\\input{chapter}\n\\include{chapters/one}\n\\includegraphics{figures/dot.png}\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n",
                "\\documentclass{article}\n\\begin{document}\n\\undefinedthing\n\\end{document}\n",
            ),
            _ => (
                "\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\nHello \\cite{k}, see \\ref{s}.\n\\section{One}\\label{s}\n\\input{chapter}\n\\include{chapters/one}\n\\includegraphics{figures/dot.png}\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n",
                "\\documentclass{article}\n\\begin{document}\n\\undefinedthing\n\\end{document}\n",
            ),
        }
    }

    fn compile_with(
        compiler: &LatexCompiler,
        folder: &Path,
        profile: CompileProfile,
        text: &str,
    ) -> CompileOutcome {
        use lino_application::{
            compile::CompilePlace,
            jobs::JobId,
            projects::{ProjectGeneration, ProjectId, RootFileRef},
        };
        use lino_document::{EditorEpoch, FileRef, SessionId, Snapshot};
        let root = folder.join("main.tex");
        fs::write(&root, text).unwrap();
        let request = CompileRequest::fixed_snapshot(
            JobId(1),
            SessionId(1),
            EditorEpoch(1),
            FileRef(1),
            ProjectId(1),
            RootFileRef(FileRef(1)),
            ProjectGeneration(1),
            profile,
            Snapshot::new(text.to_owned()).unwrap(),
            CompilePlace {
                root,
                source_path: "main.tex".into(),
                overlays: vec![],
            },
        );
        compiler
            .compile(&request, &AtomicBool::new(false))
            .unwrap_or_else(|error| panic!("{profile:?}: {error:?}"))
    }

    /// Each engine whose programs this computer has compiles a document of its own kind
    /// to a PDF with SyncTeX positions, and places an error on its file and line.
    #[test]
    fn every_installed_engine_compiles_and_places_its_errors() {
        let cache = tempfile::tempdir().unwrap();
        let compiler = LatexCompiler::new();
        compiler.configure_cache(cache.path().to_path_buf());
        for profile in CompileProfile::ALL {
            let installed = compiler.is_available(profile)
                && programs(profile)
                    .iter()
                    .all(|program| toolchain::tool(program).is_some());
            if !installed {
                eprintln!("skipped {profile:?}: not installed");
                continue;
            }
            let project = tempfile::tempdir().unwrap();
            fs::write(project.path().join("chapter.tex"), "A chapter.\n").unwrap();
            // An \include in a folder, and a PNG that the DVI routes must measure.
            fs::create_dir_all(project.path().join("chapters")).unwrap();
            fs::write(project.path().join("chapters/one.tex"), "Chapter one.\n").unwrap();
            fs::create_dir_all(project.path().join("figures")).unwrap();
            fs::write(project.path().join("figures/dot.png"), DOT_PNG).unwrap();
            fs::write(
                project.path().join("refs.bib"),
                "@book{k, author={Knuth, Donald}, title={The TeXbook}, year={1984}, publisher={Addison-Wesley}}\n",
            )
            .unwrap();
            let (good, bad) = documents(profile);
            match compile_with(&compiler, project.path(), profile, good) {
                CompileOutcome::Succeeded(output) => {
                    assert!(output.pdf.starts_with(b"%PDF-"), "{profile:?}");
                    assert!(output.sync.is_some(), "{profile:?} wrote no SyncTeX");
                }
                CompileOutcome::Failed { log, .. } => {
                    panic!(
                        "{profile:?} failed:\n{}",
                        &log[log.len().saturating_sub(3000)..]
                    )
                }
            }
            // Compiled again unchanged, the error is still named: latexmk alone would only
            // say that it failed before.
            for round in 1..=2 {
                match compile_with(&compiler, project.path(), profile, bad) {
                    CompileOutcome::Failed { diagnostics, .. } => {
                        let error = diagnostics
                            .iter()
                            .find(|item| item.severity == CompileDiagnosticSeverity::Error)
                            .unwrap_or_else(|| {
                                panic!("{profile:?}, round {round}: no error in {diagnostics:?}")
                            });
                        assert_eq!(error.file.as_deref(), Some("./main.tex"), "{profile:?}");
                        assert_eq!(error.line, Some(3), "{profile:?}");
                    }
                    CompileOutcome::Succeeded(_) => panic!("{profile:?} compiled an error"),
                }
            }
        }
    }
}
