use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// What looking up a DOI or arXiv identifier found: an entry to add, or why there is none.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum EntryLookup {
    Found {
        /// `surnameYEAR`; the library may add a letter to keep keys unique.
        key: String,
        /// The whole entry, tidied, as it would be added.
        text: String,
        doi: String,
        title: Option<String>,
        /// Short: `Lamport`, `Knuth & Lamport`, `Lamport et al.`
        author: Option<String>,
        year: Option<String>,
    },
    Failed {
        reason: LookupFailure,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum LookupFailure {
    /// The text is neither a DOI nor an arXiv identifier.
    NotAnIdentifier,
    NotFound,
    /// No answer: offline, refused or too slow.
    Unreachable,
    /// An answer that is not a usable BibTeX entry.
    Unreadable,
}
