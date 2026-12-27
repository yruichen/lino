use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum CompileProfile {
    LatexmkXelatex,
    LatexmkLualatex,
    LatexmkPdflatex,
    LatexmkDvipdfmx,
    LatexmkDvips,
    LatexmkPlatex,
    LatexmkUplatex,
    LatexmkPdftex,
    LatexmkXetex,
    LatexmkLuatex,
    Tectonic,
    Context,
}

/// A rectangle on a PDF page in PDF points from the page's top-left corner.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PdfRect {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// A line of a project file, named relative to the project folder.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SourcePosition {
    pub file: String,
    pub line: u32,
}

/// Labels and citation keys found by the last compile, for completion.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CompileSymbols {
    pub labels: Vec<String>,
    pub citations: Vec<String>,
    /// What each label printed as, like `3.1`.
    #[serde(default)]
    pub numbers: Vec<LabelNumber>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct LabelNumber {
    pub label: String,
    pub number: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum CompileJobState {
    Queued,
    Preparing,
    Compiling,
    Succeeded,
    Failed,
    Cancelled,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum CompileDiagnosticSeverity {
    Error,
    Warning,
    Info,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CompileDiagnostic {
    pub file: Option<String>,
    pub line: Option<u32>,
    pub column: Option<u32>,
    pub severity: CompileDiagnosticSeverity,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CompileStatus {
    pub job_id: String,
    pub session_id: String,
    pub project_id: String,
    pub root_file_ref: String,
    pub source_revision: String,
    pub project_generation: String,
    pub profile: CompileProfile,
    pub state: CompileJobState,
    pub artifact_ref: Option<String>,
    pub stale: bool,
    pub compiler: Option<String>,
    pub log: Option<String>,
    pub diagnostics: Vec<CompileDiagnostic>,
}
