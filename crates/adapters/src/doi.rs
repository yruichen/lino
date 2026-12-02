//! Fetches a DOI's BibTeX from doi.org. Only on the user's request, only the DOI is
//! sent, and doi.org passes the request to the registry that holds the DOI (Crossref,
//! DataCite and others). Bounded in time and size; nothing is cached or written.

use std::time::Duration;

/// How long one lookup may take, redirects included.
const TIMEOUT: Duration = Duration::from_secs(10);
/// A BibTeX entry is a few kilobytes; a megabyte is not an entry.
const MAX_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchError {
    /// The registries do not know the DOI.
    NotFound,
    /// No answer: offline, refused or too slow.
    Unreachable,
    /// An answer that is not a BibTeX entry.
    Unreadable,
}

/// The BibTeX the DOI's registry gives for it.
pub fn bibtex(doi: &str) -> Result<String, FetchError> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        .user_agent("Lino (BibTeX lookup)")
        .build()
        .into();
    let address = format!("https://doi.org/{}", encoded(doi));
    let mut response = agent
        .get(&address)
        .header("Accept", "application/x-bibtex; charset=utf-8")
        .call()
        .map_err(|error| match error {
            ureq::Error::StatusCode(404 | 410) => FetchError::NotFound,
            ureq::Error::StatusCode(_) => FetchError::Unreadable,
            _ => FetchError::Unreachable,
        })?;
    let text = response
        .body_mut()
        .with_config()
        .limit(MAX_BYTES)
        .read_to_string()
        .map_err(|_| FetchError::Unreadable)?;
    // Some registries answer with a web page when they have no BibTeX.
    if text.trim_start().starts_with('@') {
        Ok(text)
    } else {
        Err(FetchError::Unreadable)
    }
}

/// A DOI as a URL path: `/` kept, anything outside the unreserved characters escaped.
fn encoded(doi: &str) -> String {
    let mut out = String::with_capacity(doi.len());
    for byte in doi.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~/".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_doi_is_escaped_for_the_path_but_keeps_its_slashes() {
        assert_eq!(encoded("10.1145/359545.359563"), "10.1145/359545.359563");
        assert_eq!(
            encoded("10.1002/(SICI)1097-4571<3::AID>"),
            "10.1002/%28SICI%291097-4571%3C3%3A%3AAID%3E"
        );
    }
}
