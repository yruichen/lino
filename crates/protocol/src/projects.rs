use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// A LaTeX document's project as the sidebar shows it: the main file a compile
/// typesets, the files it reads in and its structure. Paths are relative to the main
/// file's folder and use `/`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct LatexProjectView {
    /// The file a compile typesets; none while several main files read this document
    /// and none has been chosen.
    pub main: Option<String>,
    pub reason: LatexMainReason,
    /// The main files that read this document, when one must be chosen.
    pub candidates: Vec<String>,
    /// This document.
    pub current: String,
    /// In the order the document reads them, each once.
    pub files: Vec<LatexProjectFile>,
    /// In document order across files.
    pub sections: Vec<LatexProjectSection>,
    pub labels: Vec<LatexProjectLabel>,
    pub citations: Vec<LatexCitation>,
    /// The keys the sources cite, each once, in document order.
    #[serde(default)]
    pub cited: Vec<String>,
    /// My Library's entries whose keys the project's own `.bib` files lack; choosing one
    /// copies it into the project. Empty when there is no library or the project reads it.
    #[serde(default)]
    pub library: Vec<LatexCitation>,
    /// The main file's preamble, up to `\begin{document}`, when this document is another
    /// file it reads in: the macros and theorem names a chapter uses are defined there.
    /// Empty when this document is the main file.
    #[serde(default)]
    pub preamble: String,
    /// The text of each file the main file reads in, when this document is the main
    /// file: the paper's words are counted across them. Empty otherwise.
    #[serde(default)]
    pub included: Vec<LatexIncludedText>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct LatexIncludedText {
    pub path: String,
    pub text: String,
}

/// How the main file was found.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum LatexMainReason {
    /// `% !TEX root = …` in this document.
    Comment,
    /// The user chose it.
    Chosen,
    /// This document has `\documentclass`.
    Itself,
    /// The one main file nearby that reads this document.
    Found,
    /// Several main files read this document; `candidates` lists them.
    Choice,
    /// Nothing reads this document; it compiles on its own.
    Alone,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum LatexFileRole {
    Main,
    Source,
    Bibliography,
    Picture,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct LatexProjectFile {
    pub path: String,
    pub role: LatexFileRole,
    /// The main file 0, what it reads in 1, and so on.
    pub depth: u16,
    /// Named but not in the project folder; TeX may find it in its installation.
    pub missing: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct LatexProjectSection {
    pub file: String,
    pub line: u32,
    /// 1 for parts and chapters, 2 for sections, down to 6.
    pub level: u8,
    pub title: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct LatexProjectLabel {
    pub file: String,
    pub line: u32,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct LatexCitation {
    pub key: String,
    pub title: Option<String>,
    /// Short: `Lamport`, `Knuth & Lamport`, `Lamport et al.`
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub year: Option<String>,
    /// The `.bib` file that has it.
    pub file: String,
    /// Where the entry starts in that file, from 1.
    #[serde(default)]
    pub line: u32,
    /// Whether the project's sources cite it.
    #[serde(default)]
    pub cited: bool,
}
