//! A folder's papers: what each PDF was found to be is remembered in the data folder
//! until the PDF changes, and the list shows what is kept beside each.
use lino_protocol::{ReadingState, ReadingStatus};
use lino_runtime::{reading, workspace::WorkspaceRuntime, DocumentRuntime};
use std::sync::atomic::AtomicBool;

#[test]
fn identifications_are_remembered_until_the_pdf_changes() {
    let folder = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let cache = data.path().join("papers.json");
    let root = folder.path().canonicalize().unwrap();
    let read = root.join("read.pdf");
    std::fs::create_dir(root.join("Later")).unwrap();
    let later = root.join("Later").join("later.pdf");
    std::fs::write(&read, b"%PDF-1.4 one").unwrap();
    std::fs::write(&later, b"%PDF-1.4 two").unwrap();
    std::fs::write(root.join("notes.txt"), b"not a paper").unwrap();

    let runtime = DocumentRuntime::default();
    runtime.configure_papers(&cache);
    let identity = runtime.identify_paper(&read, "Journal. https://doi.org/10.1000/abc.");
    assert_eq!(identity.identifier.as_deref(), Some("10.1000/abc"));
    reading::ensure_note(&read).unwrap();
    let state = ReadingState {
        position: Some(lino_protocol::ReadingPosition {
            page: 4,
            fraction: 0.5,
        }),
        ..Default::default()
    };
    reading::save_reading_state(&read, state).unwrap();
    reading::set_reading_status(&later, Some(ReadingStatus::ToRead)).unwrap();
    runtime.keep_papers();

    // Another run reads what was remembered; the unread PDF is still to be read.
    let again = DocumentRuntime::default();
    again.configure_papers(&cache);
    let folder_runtime = WorkspaceRuntime::open(&root).unwrap();
    let list = again
        .paper_list(&folder_runtime, &AtomicBool::new(false))
        .unwrap();
    assert_eq!(list.papers.len(), 2);
    let row = |name: &str| list.papers.iter().find(|row| row.name == name).unwrap();
    let first = row("read.pdf");
    assert!(first.identified && first.note);
    assert_eq!(first.identifier.as_deref(), Some("10.1000/abc"));
    assert_eq!(first.page, Some(4));
    assert_eq!(first.status, None);
    let second = row("later.pdf");
    assert!(!second.identified && !second.note);
    // On the reading list before it was ever opened.
    assert_eq!(second.status, Some(ReadingStatus::ToRead));
    assert_eq!(second.page, None);
    assert_eq!(second.folder, "Later");

    // A changed PDF is read again.
    std::fs::write(&read, b"%PDF-1.4 one, revised").unwrap();
    assert!(again.remembered_paper(&read).is_none());
}
