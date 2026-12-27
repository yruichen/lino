//! Which paper a PDF is: its DOI or arXiv identifier, read from the PDF's own metadata
//! and first page (decision 0023). Nothing here goes online.
use crate::lookup::{identify, Identifier};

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
    fn a_doi_is_compared_without_its_resolver_or_letter_case() {
        assert_eq!(
            normal_doi("https://doi.org/10.1093/COMJNL/27.2.97"),
            "10.1093/comjnl/27.2.97"
        );
        assert_eq!(normal_doi(" doi:10.1000/a "), "10.1000/a");
    }
}
