use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Where a PDF's reader was, the pages they marked and the text they highlighted, as
/// kept beside the PDF.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadingState {
    #[serde(default)]
    pub position: Option<ReadingPosition>,
    #[serde(default)]
    pub bookmarks: Vec<ReadingBookmark>,
    #[serde(default)]
    pub highlights: Vec<ReadingHighlight>,
    /// On the reading list, or finished; absent for neither.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<ReadingStatus>,
}

/// Where a paper stands on the reading list.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum ReadingStatus {
    ToRead,
    Finished,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadingPosition {
    /// From 1.
    pub page: u32,
    /// How far down the page the view starts, from 0 up to 1.
    pub fraction: f64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadingBookmark {
    /// From 1.
    pub page: u32,
    #[serde(default)]
    pub label: String,
}

/// Text marked on one page.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadingHighlight {
    pub id: String,
    /// From 1.
    pub page: u32,
    pub rects: Vec<ReadingRect>,
    pub text: String,
    /// The reader's own words on the highlight.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub comment: Option<String>,
}

/// A piece of a highlight, as fractions of its page's width and height from the page's
/// top-left corner.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadingRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// A PDF opened for reading, as the page receives it.
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
pub struct OpenedReading {
    /// The PDF's address beside the page.
    pub url: String,
    pub name: String,
    pub state: ReadingState,
    /// Why the reading state could not be read; the file beside the PDF is then left as
    /// it is and nothing is written over it.
    pub problem: Option<String>,
    /// The file name of the paper's Markdown note beside the PDF, which highlights are
    /// quoted into.
    pub note: String,
    /// A page (from 1) to open at instead of where reading stopped, as a link asks.
    pub page: Option<u32>,
}

/// A picture opened in a tab of its own.
#[derive(Clone, Debug, Default, PartialEq, Serialize, TS)]
pub struct OpenedPicture {
    /// Where its bytes are, beside the page; another each time it is read.
    pub url: String,
    pub name: String,
    /// The file's size.
    pub bytes: u32,
    /// Its place among the pictures in its folder, from 1, and how many there are.
    pub index: u32,
    pub count: u32,
}

/// Which paper a PDF open for reading is, and the library's entry for it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, TS)]
pub struct PaperIdentity {
    /// The DOI (`10.1145/…`) or arXiv identifier (`arXiv:1706.03762`) the PDF names, if
    /// any.
    pub identifier: Option<String>,
    pub entry: Option<PaperEntry>,
    /// Whether the library has a PDF of it, this one or another copy.
    pub kept: bool,
}

/// A paper in the literature library, as a line names it.
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
pub struct PaperEntry {
    pub id: u32,
    pub key: String,
    pub title: Option<String>,
    /// Short: `Lamport`, `Knuth & Lamport`, `Lamport et al.`
    pub author: Option<String>,
    pub year: Option<String>,
}

/// The user's literature library, for the Papers tab.
#[derive(Clone, Debug, Default, PartialEq, Serialize, TS)]
pub struct PaperList {
    pub papers: Vec<PaperRow>,
    pub collections: Vec<PaperCollection>,
    /// Where the library is kept; none until something is added to it.
    pub folder: Option<String>,
    /// Why the library could not be read. Nothing in it is changed then.
    pub problem: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, TS)]
pub struct PaperCollection {
    pub id: u32,
    pub name: String,
}

/// One paper of the library, and what is kept beside its PDF.
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
pub struct PaperRow {
    pub id: u32,
    /// What documents cite it by.
    pub key: String,
    pub title: Option<String>,
    /// Short: `Lamport`, `Knuth & Lamport`, `Lamport et al.`
    pub author: Option<String>,
    /// Everyone, as the details edit them: `Lamport, Leslie; Knuth, Donald E.`
    pub authors: String,
    pub year: Option<String>,
    /// The journal, book or publisher.
    pub source: Option<String>,
    /// Its DOI, or `arXiv:` and its identifier.
    pub identifier: Option<String>,
    pub tags: Vec<String>,
    /// The collections it is in.
    pub collections: Vec<u32>,
    /// When it was added, in seconds since 1970.
    #[ts(type = "number")]
    pub added: u64,
    /// The library's copy of its PDF; none when it has none, or it is no longer there.
    pub path: Option<String>,
    /// The PDF's file name; without a path, the PDF went missing.
    pub name: Option<String>,
    /// Whether the PDF has been read for its identifier.
    pub identified: bool,
    /// The page (from 1) reading stopped at, when a place is kept.
    pub page: Option<u32>,
    pub bookmarks: u32,
    pub highlights: u32,
    /// Its note (`.md` beside it) exists.
    pub note: bool,
    /// When its reading state last changed, in seconds since 1970.
    #[ts(type = "number | null")]
    pub read: Option<u64>,
    pub status: Option<ReadingStatus>,
}

/// Every highlight in the library's PDFs, for the Highlights view.
#[derive(Clone, Debug, Default, PartialEq, Serialize, TS)]
pub struct HighlightList {
    pub highlights: Vec<HighlightRow>,
}

/// One highlight and the paper it was made in.
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
pub struct HighlightRow {
    /// The PDF's path.
    pub path: String,
    pub entry: PaperEntry,
    pub id: String,
    /// From 1.
    pub page: u32,
    pub text: String,
    pub comment: Option<String>,
}

/// The notes that may hold flashcards, under the open folder and in the library, for the
/// Papers tab's Review view.
#[derive(Clone, Debug, Default, PartialEq, Serialize, TS)]
pub struct CardNotes {
    pub notes: Vec<CardNote>,
    /// Some notes were left out: too many or too large, or one could not be read.
    pub truncated: bool,
}

/// A note that may hold flashcards, with its text for the editor to read them from.
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
pub struct CardNote {
    /// The note's path.
    pub path: String,
    /// Its path from the folder.
    pub relative: String,
    pub name: String,
    pub text: String,
}
