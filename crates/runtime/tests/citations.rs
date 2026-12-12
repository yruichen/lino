use lino_runtime::{citations::bibliographies, DocumentRuntime};
use std::fs;

const REFS: &str = "@book{knuth1984,\n  author = {Donald E. Knuth},\n  title = {The {TeX}book},\n  year = 1984\n}\n\n@article{lamport1994, author = {Leslie Lamport}, title = {LaTeX}, year = {1994}}\n";

#[test]
fn a_document_cites_the_bib_files_beside_it_or_those_it_names() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("paper.md");
    fs::write(&path, "As [@knuth1984] shows.").unwrap();
    fs::write(directory.path().join("refs.bib"), REFS).unwrap();
    fs::create_dir(directory.path().join("more")).unwrap();
    fs::write(
        directory.path().join("more/other.bib"),
        "@misc{other, title = {Other}}",
    )
    .unwrap();
    let runtime = DocumentRuntime::default();
    let doc = runtime.open_file(&path, None).unwrap();

    let list = runtime
        .markdown_citations(&doc.status.session_id, &[])
        .unwrap();
    assert!(list.complete);
    let keys: Vec<_> = list
        .entries
        .iter()
        .map(|entry| entry.key.as_str())
        .collect();
    assert_eq!(keys, ["knuth1984", "lamport1994"]);
    let knuth = &list.entries[0];
    assert_eq!(knuth.author.as_deref(), Some("Knuth"));
    assert_eq!(knuth.year.as_deref(), Some("1984"));
    assert_eq!(knuth.file, "refs.bib");
    assert_eq!(knuth.line, 1);
    assert!(!knuth.library);

    // Front matter's `bibliography:` replaces the files beside the document.
    let named = runtime
        .markdown_citations(&doc.status.session_id, &["more/other.bib".into()])
        .unwrap();
    assert_eq!(named.entries.len(), 1);
    assert_eq!(named.entries[0].key, "other");
    assert!(named.complete);
    let missing = runtime
        .markdown_citations(&doc.status.session_id, &["gone.bib".into()])
        .unwrap();
    assert!(missing.entries.is_empty());
    assert!(
        !missing.complete,
        "a key may be in the file that is missing"
    );
}

#[test]
fn only_bib_files_are_read_and_in_name_order() {
    let directory = tempfile::tempdir().unwrap();
    for name in ["b.bib", "a.BIB", "notes.md", "c.txt"] {
        fs::write(directory.path().join(name), "").unwrap();
    }
    let (files, complete) = bibliographies(&directory.path().join("paper.md"), &[]);
    let names: Vec<_> = files
        .iter()
        .map(|file| file.file_name().unwrap().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, ["a.BIB", "b.bib"]);
    assert!(complete);
}
