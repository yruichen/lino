use crate::{
    jobs::JobId,
    projects::{ProjectGeneration, ProjectId, RootFileRef},
};
use lino_document::{EditorEpoch, FileRef, Revision, SessionId, Snapshot};
use std::{path::PathBuf, sync::Arc};

/// Profiles are fixed: the user chooses an engine, but no arbitrary compiler
/// arguments or shell-escape settings cross the application boundary.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Default)]
pub enum CompileProfile {
    #[default]
    LatexmkXelatex,
    LatexmkLualatex,
    LatexmkPdflatex,
    /// LaTeX to DVI, then dvipdfmx.
    LatexmkDvipdfmx,
    /// LaTeX to DVI, then dvips and ps2pdf.
    LatexmkDvips,
    /// Japanese pLaTeX to DVI, then dvipdfmx, with pbibtex and mendex.
    LatexmkPlatex,
    /// Unicode upLaTeX to DVI, then dvipdfmx, with upbibtex and upmendex.
    LatexmkUplatex,
    /// Plain TeX documents, which end in `\bye`.
    LatexmkPdftex,
    LatexmkXetex,
    LatexmkLuatex,
    /// Tectonic, which fetches the packages a document needs and reruns by itself.
    Tectonic,
    /// ConTeXt (LuaMetaTeX), whose documents use `\starttext`.
    Context,
}

impl CompileProfile {
    pub const ALL: [Self; 12] = [
        Self::LatexmkXelatex,
        Self::LatexmkLualatex,
        Self::LatexmkPdflatex,
        Self::LatexmkDvipdfmx,
        Self::LatexmkDvips,
        Self::LatexmkPlatex,
        Self::LatexmkUplatex,
        Self::LatexmkPdftex,
        Self::LatexmkXetex,
        Self::LatexmkLuatex,
        Self::Tectonic,
        Self::Context,
    ];

    /// The name a preference or `% !TEX program` gives this profile.
    pub fn engine(self) -> &'static str {
        match self {
            Self::LatexmkXelatex => "xelatex",
            Self::LatexmkLualatex => "lualatex",
            Self::LatexmkPdflatex => "pdflatex",
            Self::LatexmkDvipdfmx => "latex-dvipdfmx",
            Self::LatexmkDvips => "latex-dvips",
            Self::LatexmkPlatex => "platex",
            Self::LatexmkUplatex => "uplatex",
            Self::LatexmkPdftex => "pdftex",
            Self::LatexmkXetex => "xetex",
            Self::LatexmkLuatex => "luatex",
            Self::Tectonic => "tectonic",
            Self::Context => "context",
        }
    }

    /// The program that runs the build: latexmk, or the engine that reruns by itself.
    pub fn driver(self) -> &'static str {
        match self {
            Self::Tectonic => "tectonic",
            Self::Context => "context",
            _ => "latexmk",
        }
    }

    pub fn from_engine(name: &str) -> Option<Self> {
        let name = name.trim().to_ascii_lowercase();
        match name.as_str() {
            // Plain `latex` names the DVI route in some editors and pdfLaTeX in others;
            // PDF output means pdfLaTeX, as Lino has always read it.
            "latex" => Some(Self::LatexmkPdflatex),
            "dvipdfmx" | "latex+dvipdfmx" => Some(Self::LatexmkDvipdfmx),
            "dvips" | "latex+dvips" => Some(Self::LatexmkDvips),
            "mkiv" | "lmtx" | "contextmkiv" => Some(Self::Context),
            name => Self::ALL
                .into_iter()
                .find(|profile| profile.engine() == name),
        }
    }

    /// `text` with its `% !TEX program` line naming `engine`: the line it has among its
    /// leading comments is rewritten, or one is added at the top.
    pub fn with_program(text: &str, engine: &str) -> String {
        let line = format!("% !TEX program = {engine}");
        let mut offset = 0;
        for (index, current) in text.split_inclusive('\n').enumerate() {
            if index >= 32 {
                break;
            }
            let trimmed = current.trim();
            if !trimmed.is_empty() {
                let Some(comment) = trimmed.strip_prefix('%') else {
                    break;
                };
                let comment = comment.trim_start().to_ascii_lowercase();
                if let Some(rest) = comment.strip_prefix("!tex") {
                    let rest = rest.trim_start();
                    if rest.starts_with("ts-program") || rest.starts_with("program") {
                        let ending = &current[current.trim_end_matches(['\r', '\n']).len()..];
                        return format!(
                            "{}{line}{ending}{}",
                            &text[..offset],
                            &text[offset + current.len()..]
                        );
                    }
                }
            }
            offset += current.len();
        }
        format!("{line}\n{text}")
    }

    /// The engine a document names for itself with `% !TEX program = …` (or the
    /// `TS-program` spelling) among its leading comment lines. A document that needs
    /// one engine compiles with it whatever the preference says.
    pub fn from_magic_comment(source: &str) -> Option<Self> {
        for line in source.lines().take(32) {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let Some(comment) = line.strip_prefix('%') else {
                break;
            };
            let comment = comment.trim_start().to_ascii_lowercase();
            let Some(rest) = comment.strip_prefix("!tex") else {
                continue;
            };
            let rest = rest.trim_start();
            let rest = rest
                .strip_prefix("ts-program")
                .or_else(|| rest.strip_prefix("program"));
            if let Some(value) = rest.and_then(|rest| rest.trim_start().strip_prefix('=')) {
                return Self::from_engine(value);
            }
        }
        None
    }
}

/// A rectangle on a PDF page in PDF points, measured from the page's top-left corner.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PageRect {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// A typeset line: the box TeX built, in scaled points from the page's top-left corner,
/// and the input line it was finished on.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SyncLine {
    pub page: u32,
    pub left: i64,
    pub top: i64,
    pub width: i64,
    pub height: i64,
    pub file: u32,
    pub line: u32,
}

/// A position inside a typeset line (a glyph run, glue, kern or formula) and the input
/// line it came from; a paragraph's words keep their own lines though its boxes do not.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SyncPoint {
    /// The index of the line it sits in.
    pub within: u32,
    pub x: i64,
    pub file: u32,
    pub line: u32,
}

/// Where each part of the source landed in the PDF, from the compiler's SyncTeX output,
/// limited to the project's own files. Paths are relative to the project folder.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct SyncIndex {
    pub files: Vec<String>,
    pub lines: Vec<SyncLine>,
    pub points: Vec<SyncPoint>,
}

/// Scaled points in a PDF point: 65536 per TeX point, 72.27 TeX points per 72.
const SP_PER_BP: f64 = 65536.0 * 72.27 / 72.0;

impl SyncIndex {
    /// The source line typeset at a point on a page: the innermost line there (or the
    /// nearest above or below), then the position in it closest to the point.
    pub fn source_at(&self, page: u32, x: f64, y: f64) -> Option<(&str, u32)> {
        let (x, y) = ((x * SP_PER_BP) as i64, (y * SP_PER_BP) as i64);
        let on_page = self
            .lines
            .iter()
            .enumerate()
            .filter(|(_, line)| line.page == page);
        let containing = on_page
            .clone()
            .filter(|(_, line)| {
                y >= line.top
                    && y <= line.top + line.height
                    && x >= line.left
                    && x <= line.left + line.width
            })
            .min_by_key(|(_, line)| line.width.saturating_mul(line.height));
        let (index, line) = containing.or_else(|| {
            on_page.min_by_key(|(_, line)| {
                if y < line.top {
                    line.top - y
                } else {
                    (y - line.top - line.height).max(0)
                }
            })
        })?;
        let (file, number) = self
            .points
            .iter()
            .filter(|point| point.within as usize == index)
            .min_by_key(|point| (point.x - x).abs())
            .map_or((line.file, line.line), |point| (point.file, point.line));
        Some((self.files.get(file as usize)?.as_str(), number))
    }

    /// The lines typeset from a source line, on the first page they appear. A line that
    /// produced nothing (a comment, a blank line) shows the next one that did.
    pub fn pdf_at(&self, file: &str, line: u32) -> Vec<PageRect> {
        let Some(file) = self.files.iter().position(|name| name == file) else {
            return Vec::new();
        };
        let file = file as u32;
        let sources = self
            .points
            .iter()
            .map(|point| (point.file, point.line, point.within as usize))
            .chain(
                self.lines
                    .iter()
                    .enumerate()
                    .map(|(index, entry)| (entry.file, entry.line, index)),
            )
            .filter(|(owner, _, _)| *owner == file);
        let Some(target) = sources
            .clone()
            .map(|(_, number, _)| number)
            .filter(|number| *number >= line)
            .min()
            .or_else(|| sources.clone().map(|(_, number, _)| number).max())
        else {
            return Vec::new();
        };
        let mut found: Vec<usize> = sources
            .filter(|(_, number, _)| *number == target)
            .map(|(_, _, index)| index)
            .collect();
        found.sort_unstable();
        found.dedup();
        let Some(page) = found.iter().map(|index| self.lines[*index].page).min() else {
            return Vec::new();
        };
        found
            .into_iter()
            .map(|index| self.lines[index])
            .filter(|entry| entry.page == page)
            .map(|entry| PageRect {
                page,
                x: entry.left as f64 / SP_PER_BP,
                y: entry.top as f64 / SP_PER_BP,
                width: entry.width as f64 / SP_PER_BP,
                height: entry.height as f64 / SP_PER_BP,
            })
            .collect()
    }
}

/// Names a document can refer to, found while compiling: `\label` keys from the
/// project's auxiliary files and entry keys from its `.bib` files.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ProjectSymbols {
    pub labels: Vec<String>,
    pub citations: Vec<String>,
    /// What each label printed as in the last compile, like `3.1` for a table: a
    /// reference reads as its number. Labels whose number is not plain text are left out.
    pub numbers: Vec<(String, String)>,
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct ArtifactRef(pub u64);

/// Where a compile runs: the main file, and where open documents' text goes in its
/// folder. A document compiled on its own is its own main file.
#[derive(Clone, Debug)]
pub struct CompilePlace {
    /// The main file on disk; its folder is the project folder.
    pub root: PathBuf,
    /// Where the owner document's text goes, relative to the project folder.
    pub source_path: String,
    /// Other open project files' text, compiled in place of what is on disk.
    pub overlays: Vec<(String, Snapshot)>,
}

#[derive(Clone, Debug)]
pub struct CompileRequest {
    pub job_id: JobId,
    pub owner_session: SessionId,
    pub owner_epoch: EditorEpoch,
    /// The owner document's file: the compile is current while the session keeps it.
    pub owner_file: FileRef,
    pub project_id: ProjectId,
    pub root_file: RootFileRef,
    pub source_revision: Revision,
    pub project_generation: ProjectGeneration,
    pub profile: CompileProfile,
    pub source: Snapshot,
    pub place: CompilePlace,
}

impl CompileRequest {
    // The constructor keeps every identity explicit so a compile cannot
    // accidentally inherit a mutable session or project field.
    #[allow(clippy::too_many_arguments)]
    pub fn fixed_snapshot(
        job_id: JobId,
        owner_session: SessionId,
        owner_epoch: EditorEpoch,
        owner_file: FileRef,
        project_id: ProjectId,
        root_file: RootFileRef,
        project_generation: ProjectGeneration,
        profile: CompileProfile,
        source: Snapshot,
        place: CompilePlace,
    ) -> Self {
        Self {
            job_id,
            owner_session,
            owner_epoch,
            owner_file,
            project_id,
            root_file,
            source_revision: source.revision(),
            project_generation,
            profile,
            source,
            place,
        }
    }

    pub fn revision(&self) -> Revision {
        self.source_revision
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompileDiagnosticSeverity {
    Error,
    Warning,
    Info,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompileDiagnostic {
    pub file: Option<String>,
    pub line: Option<u32>,
    pub column: Option<u32>,
    pub severity: CompileDiagnosticSeverity,
    pub message: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompileOutput {
    pub artifact: ArtifactRef,
    pub pdf: Vec<u8>,
    pub log: String,
    pub diagnostics: Vec<CompileDiagnostic>,
    pub compiler: String,
    /// Absent when the engine wrote no SyncTeX data or it was too large to read.
    pub sync: Option<Arc<SyncIndex>>,
    pub symbols: ProjectSymbols,
}

/// What an earlier build left in the cache: its last PDF and when it was written, and the
/// log of its last run, which is newer than the PDF when that run failed.
#[derive(Clone, Debug)]
pub struct CachedBuild {
    /// Absent while the project has never compiled to the end.
    pub pdf: Option<(Vec<u8>, std::time::SystemTime)>,
    pub report: Option<CachedReport>,
    pub sync: Option<Arc<SyncIndex>>,
    pub symbols: ProjectSymbols,
}

#[derive(Clone, Debug)]
pub struct CachedReport {
    pub log: String,
    pub written: std::time::SystemTime,
    pub diagnostics: Vec<CompileDiagnostic>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CompileOutcome {
    Succeeded(CompileOutput),
    Failed {
        log: String,
        diagnostics: Vec<CompileDiagnostic>,
        symbols: ProjectSymbols,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CompileError {
    /// The program the profile builds with, such as latexmk, was not found.
    CompilerUnavailable(&'static str),
    Cancelled,
    TimedOut,
    OutputLimit,
    Io(String),
}

#[cfg(test)]
mod tests {
    use super::*;
    use lino_document::{FileRef, SessionId};

    #[test]
    fn compile_request_captures_an_immutable_revision_and_profile() {
        let source = Snapshot::new("\\documentclass{article}\n".to_owned()).unwrap();
        let request = CompileRequest::fixed_snapshot(
            JobId(3),
            SessionId(4),
            EditorEpoch(8),
            FileRef(6),
            ProjectId(5),
            RootFileRef(FileRef(6)),
            ProjectGeneration(7),
            CompileProfile::LatexmkXelatex,
            source.clone(),
            CompilePlace {
                root: PathBuf::from("paper.tex"),
                source_path: "paper.tex".into(),
                overlays: vec![],
            },
        );
        assert_eq!(request.revision(), source.revision());
        assert_eq!(request.owner_epoch, EditorEpoch(8));
        assert_eq!(request.project_generation, ProjectGeneration(7));
        assert_eq!(request.profile, CompileProfile::LatexmkXelatex);
        assert_eq!(request.source.text(), "\\documentclass{article}\n");
    }

    #[test]
    fn a_magic_comment_names_the_engine_only_in_the_leading_comments() {
        let named = |text: &str| CompileProfile::from_magic_comment(text);
        assert_eq!(
            named("% !TEX program = lualatex\n\\documentclass{article}\n"),
            Some(CompileProfile::LatexmkLualatex)
        );
        assert_eq!(
            named("\n%!TeX TS-program=pdflatex\n"),
            Some(CompileProfile::LatexmkPdflatex)
        );
        assert_eq!(
            named("% notes\n% !TEX program = XeLaTeX\n"),
            Some(CompileProfile::LatexmkXelatex)
        );
        assert_eq!(
            named("% !TEX program = context\n"),
            Some(CompileProfile::Context)
        );
        assert_eq!(
            named("% !TEX program = upLaTeX\n"),
            Some(CompileProfile::LatexmkUplatex)
        );
        assert_eq!(named("% !TEX program = troff\n"), None);
        assert_eq!(
            named("\\documentclass{article}\n% !TEX program = lualatex\n"),
            None
        );
        assert_eq!(named("% !TEX root = main.tex\n"), None);
    }

    #[test]
    fn choosing_an_engine_rewrites_or_adds_the_program_line() {
        let with = CompileProfile::with_program;
        assert_eq!(
            with("\\documentclass{article}\n", "lualatex"),
            "% !TEX program = lualatex\n\\documentclass{article}\n"
        );
        assert_eq!(
            with(
                "% Paper\r\n%!TeX TS-program=pdflatex\r\n\\documentclass{article}\r\n",
                "uplatex"
            ),
            "% Paper\r\n% !TEX program = uplatex\r\n\\documentclass{article}\r\n"
        );
        // A program line after the preamble starts is not the document's own.
        assert_eq!(
            with(
                "\\documentclass{article}\n% !TEX program = xelatex\n",
                "context"
            ),
            "% !TEX program = context\n\\documentclass{article}\n% !TEX program = xelatex\n"
        );
        let chosen = with("% !TEX root = main.tex\n", "xetex");
        assert_eq!(
            CompileProfile::from_magic_comment(&chosen),
            Some(CompileProfile::LatexmkXetex)
        );
    }

    #[test]
    fn every_engine_reads_back_from_its_own_name() {
        for profile in CompileProfile::ALL {
            assert_eq!(CompileProfile::from_engine(profile.engine()), Some(profile));
        }
    }

    fn index() -> SyncIndex {
        let sp = |points: f64| (points * SP_PER_BP) as i64;
        // Page 1: a paragraph from lines 10–11 typeset as two lines finished on line 11,
        // then a heading from line 13. Page 2 holds line 20.
        let line = |page, top, file, line| SyncLine {
            page,
            left: sp(72.0),
            top: sp(top),
            width: sp(400.0),
            height: sp(12.0),
            file,
            line,
        };
        SyncIndex {
            files: vec!["main.tex".into(), "chapter.tex".into()],
            lines: vec![
                line(1, 100.0, 0, 11),
                line(1, 114.0, 0, 11),
                line(1, 140.0, 0, 13),
                line(2, 100.0, 1, 20),
            ],
            points: vec![
                SyncPoint {
                    within: 0,
                    x: sp(80.0),
                    file: 0,
                    line: 10,
                },
                SyncPoint {
                    within: 1,
                    x: sp(80.0),
                    file: 0,
                    line: 10,
                },
                SyncPoint {
                    within: 1,
                    x: sp(300.0),
                    file: 0,
                    line: 11,
                },
            ],
        }
    }

    #[test]
    fn a_point_in_the_pdf_finds_the_word_s_own_source_line() {
        let index = index();
        assert_eq!(index.source_at(1, 90.0, 106.0), Some(("main.tex", 10)));
        assert_eq!(index.source_at(1, 310.0, 120.0), Some(("main.tex", 11)));
        // Between lines, the nearest line wins; a line without positions answers itself.
        assert_eq!(index.source_at(1, 200.0, 135.0), Some(("main.tex", 13)));
        assert_eq!(index.source_at(2, 200.0, 50.0), Some(("chapter.tex", 20)));
        assert_eq!(index.source_at(3, 200.0, 50.0), None);
    }

    #[test]
    fn a_source_line_finds_where_it_was_typeset() {
        let index = index();
        let rects = index.pdf_at("main.tex", 10);
        assert_eq!(rects.len(), 2);
        assert!(rects.iter().all(|rect| rect.page == 1));
        assert!((rects[0].y - 100.0).abs() < 0.01 && (rects[0].x - 72.0).abs() < 0.01);
        // A line that typeset nothing shows the next one that did.
        assert_eq!(index.pdf_at("main.tex", 12)[0].y.round(), 140.0);
        assert_eq!(index.pdf_at("chapter.tex", 1)[0].page, 2);
        assert!(index.pdf_at("missing.tex", 1).is_empty());
    }
}
