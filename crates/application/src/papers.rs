//! Which paper a PDF is: its DOI or arXiv identifier, read from the PDF's own metadata
//! and first page, and the entry a bibliography has for it (decision 0023). Nothing
//! here goes online; looking up a paper a library lacks is the reader's choice.
use std::collections::HashMap;

use crate::{
    lookup::{identify, Identifier},
    projects::{bib_blocks, bib_entries, field, BibEntry},
};

/// How much of a PDF's text is read for its identifier: its metadata and first page.
pub const MAX_IDENTITY_TEXT: usize = 64 * 1024;

/// The paper's identifier in `text` (the PDF's metadata, then its first page). A DOI
/// wins over an arXiv identifier: a paper published after its preprint names its
/// journal's DOI, and an arXiv DOI is read as the arXiv paper it names.
pub fn find_identifier(text: &str) -> Option<Identifier> {
    let text = &text[..floor(text, MAX_IDENTITY_TEXT)];
    dois(text).next().or_else(|| arxiv_ids(text).next())
}

/// DOIs in running text: `10.` and a registrant at a word's start, a `/`, then the
/// suffix up to a space; punctuation that ends the sentence around it is left out.
fn dois(text: &str) -> impl Iterator<Item = Identifier> + '_ {
    text.match_indices("10.").filter_map(move |(at, _)| {
        let before = text[..at].chars().next_back();
        if before.is_some_and(|c| c.is_alphanumeric() || c == '.') {
            return None;
        }
        let rest = &text[at..];
        let end = rest
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '<' | '>' | '{' | '}'))
            .unwrap_or(rest.len());
        let mut candidate = &rest[..end];
        loop {
            let trimmed = candidate.trim_end_matches(['.', ',', ';', ':', '\'']);
            // A closing bracket belongs to the DOI only when it opened inside it.
            let trimmed = match trimmed.chars().next_back() {
                Some(close @ (')' | ']')) => {
                    let open = if close == ')' { '(' } else { '[' };
                    if trimmed.matches(open).count() < trimmed.matches(close).count() {
                        &trimmed[..trimmed.len() - 1]
                    } else {
                        trimmed
                    }
                }
                _ => trimmed,
            };
            if trimmed == candidate {
                break;
            }
            candidate = trimmed;
        }
        identify(candidate)
    })
}

/// arXiv identifiers stamped as `arXiv:1706.03762v5` or `arXiv:hep-th/9901001`.
fn arxiv_ids(text: &str) -> impl Iterator<Item = Identifier> + '_ {
    let lower = text.to_ascii_lowercase();
    let starts: Vec<usize> = lower.match_indices("arxiv:").map(|(at, _)| at).collect();
    starts.into_iter().filter_map(move |at| {
        let rest = text[at + "arxiv:".len()..].trim_start();
        let end = rest
            .find(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | ')' | ']'))
            .unwrap_or(rest.len());
        identify(&format!("arXiv:{}", rest[..end].trim_end_matches('.')))
    })
}

/// A DOI as libraries compare them: lower case, without a resolver in front.
pub fn normal_doi(doi: &str) -> String {
    let lower = doi.trim().to_lowercase();
    [
        "https://doi.org/",
        "http://doi.org/",
        "https://dx.doi.org/",
        "http://dx.doi.org/",
        "doi:",
    ]
    .iter()
    .find_map(|prefix| lower.strip_prefix(prefix))
    .unwrap_or(&lower)
    .trim()
    .to_owned()
}

/// A library's entries by the papers they are: by normalized DOI (an arXiv paper's
/// included, as `10.48550/arxiv.<id>`) and by arXiv identifier from `eprint` or an
/// arXiv link. Built in one pass; the first entry for a paper wins.
pub struct LibraryIndex {
    entries: Vec<BibEntry>,
    by_doi: HashMap<String, usize>,
    by_arxiv: HashMap<String, usize>,
}

impl LibraryIndex {
    pub fn new(bib: &str) -> Self {
        let entries = bib_entries(bib);
        let position: HashMap<&str, usize> = entries
            .iter()
            .enumerate()
            .rev()
            .map(|(index, entry)| (entry.key.as_str(), index))
            .collect();
        let mut by_doi = HashMap::new();
        let mut by_arxiv = HashMap::new();
        for block in bib_blocks(bib) {
            let Some((key, fields)) = block.entry(bib) else {
                continue;
            };
            let Some(&index) = position.get(key) else {
                continue;
            };
            if let Some(doi) = field(fields, "doi") {
                by_doi.entry(normal_doi(&doi)).or_insert(index);
            }
            let arxiv = field(fields, "eprint")
                .and_then(|eprint| {
                    identify(&format!(
                        "arXiv:{}",
                        eprint.trim().trim_start_matches("arXiv:")
                    ))
                })
                .or_else(|| field(fields, "url").and_then(|url| identify(&url)));
            if let Some(Identifier::Arxiv(id)) = arxiv {
                by_arxiv.entry(id.to_lowercase()).or_insert(index);
            }
        }
        Self {
            entries,
            by_doi,
            by_arxiv,
        }
    }

    /// The entry for this paper: the same DOI, or for an arXiv paper the same arXiv
    /// identifier.
    pub fn find(&self, paper: &Identifier) -> Option<&BibEntry> {
        let by_doi = self.by_doi.get(&normal_doi(&paper.doi()));
        let by_arxiv = match paper {
            Identifier::Arxiv(id) => self.by_arxiv.get(&id.to_lowercase()),
            Identifier::Doi(_) => None,
        };
        by_doi.or(by_arxiv).map(|&index| &self.entries[index])
    }
}

/// `base`, or with the first free letter (then number) after it, as the library view
/// keeps keys unique.
pub fn unique_key(base: &str, taken: &[String]) -> String {
    let free = |key: &str| !taken.iter().any(|other| other.eq_ignore_ascii_case(key));
    if free(base) {
        return base.to_owned();
    }
    ('b'..='z')
        .map(|letter| format!("{base}{letter}"))
        .chain((2..).map(|number| format!("{base}{number}")))
        .find(|key| free(key))
        .unwrap_or_else(|| base.to_owned())
}

/// The entry `text` (one `@kind{key,`) with another key.
pub fn with_key(text: &str, key: &str) -> String {
    let Some(block) = bib_blocks(text).next() else {
        return text.to_owned();
    };
    let Some((old, _)) = block.entry(text) else {
        return text.to_owned();
    };
    let start = block.body.start + text[block.body.clone()].find(old).unwrap_or(0);
    format!("{}{key}{}", &text[..start], &text[start + old.len()..])
}

fn floor(text: &str, limit: usize) -> usize {
    let mut end = limit.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    end
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_doi_on_the_first_page_names_the_paper() {
        let page = "Proceedings of X. DOI: https://doi.org/10.1145/3292500.3330701. Some text";
        assert_eq!(
            find_identifier(page),
            Some(Identifier::Doi("10.1145/3292500.3330701".into()))
        );
        // Closing brackets and full stops around it are the sentence's.
        assert_eq!(
            find_identifier("(see 10.1000/xyz(2)abc).").map(|id| id.doi()),
            Some("10.1000/xyz(2)abc".into())
        );
        // A number that only looks like the start of one is not.
        assert_eq!(find_identifier("version 210.5/2 of the dataset"), None);
    }

    #[test]
    fn an_arxiv_stamp_names_the_paper_when_there_is_no_doi() {
        assert_eq!(
            find_identifier("arXiv:1706.03762v5 [cs.CL] 6 Dec 2017"),
            Some(Identifier::Arxiv("1706.03762".into()))
        );
        assert_eq!(
            find_identifier("arXiv:1706.03762v5 … DOI 10.18653/v1/N19-1423"),
            Some(Identifier::Doi("10.18653/v1/N19-1423".into()))
        );
    }

    #[test]
    fn the_library_entry_is_found_by_doi_or_arxiv_identifier() {
        let bib = "@article{knuth1984,\n  title = {Literate Programming},\n  author = {Knuth, Donald},\n  year = {1984},\n  doi = {https://doi.org/10.1093/COMJNL/27.2.97},\n}\n@misc{vaswani2017,\n  title = {Attention Is All You Need},\n  eprint = {1706.03762v2},\n  archivePrefix = {arXiv},\n}\n";
        let library = LibraryIndex::new(bib);
        let knuth = library
            .find(&Identifier::Doi("10.1093/comjnl/27.2.97".into()))
            .unwrap();
        assert_eq!(knuth.key, "knuth1984");
        assert_eq!(knuth.title.as_deref(), Some("Literate Programming"));
        let vaswani = library
            .find(&Identifier::Arxiv("1706.03762".into()))
            .unwrap();
        assert_eq!(vaswani.key, "vaswani2017");
        assert!(library
            .find(&Identifier::Doi("10.1000/other".into()))
            .is_none());
        // An arXiv paper is also found by the arXiv DOI an entry gives.
        let by_doi = LibraryIndex::new("@misc{a,\n  doi = {10.48550/arXiv.2101.00001},\n}\n");
        assert_eq!(
            by_doi
                .find(&Identifier::Arxiv("2101.00001".into()))
                .map(|entry| entry.key.as_str()),
            Some("a")
        );
    }

    #[test]
    fn a_new_key_stays_unique_and_replaces_the_entrys_own() {
        let taken = vec!["smith2020".to_owned(), "Smith2020b".to_owned()];
        assert_eq!(unique_key("smith2020", &taken), "smith2020c");
        assert_eq!(unique_key("jones2021", &taken), "jones2021");
        assert_eq!(
            with_key("@article{smith2020,\n  title = {X},\n}\n", "smith2020c"),
            "@article{smith2020c,\n  title = {X},\n}\n"
        );
    }
}
