//! Looking an entry up goes online, so these run only when asked:
//! `cargo test -p lino-runtime --test lookup -- --ignored`. They send two public
//! identifiers to doi.org and nothing else.

use lino_protocol::{EntryLookup, LookupFailure};
use lino_runtime::library::look_up;

#[test]
#[ignore = "goes online"]
fn a_doi_and_an_arxiv_identifier_come_back_as_tidy_entries() {
    let EntryLookup::Found { key, text, .. } = look_up("https://doi.org/10.1145/359545.359563")
    else {
        panic!("the DOI was not found");
    };
    assert_eq!(key, "lamport1978");
    assert!(text.starts_with("@article{lamport1978,"), "{text}");
    assert!(text.contains("  month = jul,"), "{text}");

    let EntryLookup::Found { key, text, .. } = look_up("arXiv:1706.03762v7") else {
        panic!("the arXiv paper was not found");
    };
    assert_eq!(key, "vaswani2017");
    assert!(text.contains("eprint = {1706.03762}"), "{text}");
}

#[test]
#[ignore = "goes online"]
fn an_unknown_doi_is_not_found() {
    assert_eq!(
        look_up("10.1145/notarealdoi999"),
        EntryLookup::Failed {
            reason: LookupFailure::NotFound
        }
    );
}

#[test]
fn text_that_is_no_identifier_is_refused_without_going_online() {
    assert_eq!(
        look_up("not a doi"),
        EntryLookup::Failed {
            reason: LookupFailure::NotAnIdentifier
        }
    );
}
