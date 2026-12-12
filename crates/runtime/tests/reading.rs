use lino_protocol::{
    ReadingBookmark, ReadingHighlight, ReadingPosition, ReadingRect, ReadingState, ReadingStatus,
};
use lino_runtime::{
    reading::{
        ensure_note, load_reading_state, read_pdf, readable, save_reading_state, set_reading_status,
    },
    DocumentRuntime,
};
use std::fs;

const PDF: &[u8] = b"%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n";

fn state(page: u32, bookmarks: &[(u32, &str)]) -> ReadingState {
    ReadingState {
        position: Some(ReadingPosition {
            page,
            fraction: 0.25,
        }),
        bookmarks: bookmarks
            .iter()
            .map(|(page, label)| ReadingBookmark {
                page: *page,
                label: (*label).into(),
            })
            .collect(),
        highlights: vec![],
        status: None,
    }
}

fn highlight(id: &str, page: u32, text: &str) -> ReadingHighlight {
    ReadingHighlight {
        id: id.into(),
        page,
        rects: vec![ReadingRect {
            x: 0.1,
            y: 0.3,
            width: 0.6,
            height: 0.02,
        }],
        text: text.into(),
        comment: None,
    }
}

#[test]
fn highlights_round_trip_beside_the_pdf() {
    let folder = tempfile::tempdir().unwrap();
    let pdf = folder.path().join("Paper.pdf");
    fs::write(&pdf, PDF).unwrap();
    let mut marked = state(1, &[]);
    marked.position.as_mut().unwrap().fraction = 0.0;
    marked.highlights = vec![highlight("b", 5, "later"), highlight("a", 2, "earlier")];
    save_reading_state(&pdf, marked.clone()).unwrap();
    // Highlights alone are worth a file, and keep the order they were made in.
    assert_eq!(load_reading_state(&pdf), (marked, None));
    assert_eq!(fs::read(&pdf).unwrap(), PDF);
}

#[test]
fn a_highlight_keeps_its_comment_and_a_blank_one_is_left_out() {
    let folder = tempfile::tempdir().unwrap();
    let pdf = folder.path().join("Paper.pdf");
    fs::write(&pdf, PDF).unwrap();
    let mut marked = state(2, &[]);
    let mut commented = highlight("a", 2, "a claim");
    commented.comment = Some("  Check the sample size.\nTable 2  ".into());
    let mut blank = highlight("b", 3, "another");
    blank.comment = Some("   ".into());
    marked.highlights = vec![commented, blank];
    save_reading_state(&pdf, marked).unwrap();
    let (kept, problem) = load_reading_state(&pdf);
    assert_eq!(problem, None);
    assert_eq!(
        kept.highlights[0].comment.as_deref(),
        Some("Check the sample size.\nTable 2")
    );
    assert_eq!(kept.highlights[1].comment, None);
    let side = fs::read_to_string(folder.path().join(".Paper.pdf.lino.json")).unwrap();
    assert_eq!(side.matches("\"comment\"").count(), 1);
}

#[test]
fn a_paper_goes_on_the_reading_list_and_keeps_its_place_when_finished() {
    let folder = tempfile::tempdir().unwrap();
    let pdf = folder.path().join("Paper.pdf");
    fs::write(&pdf, PDF).unwrap();
    // A paper not yet opened can go on the list: that alone makes the side file.
    set_reading_status(&pdf, Some(ReadingStatus::ToRead)).unwrap();
    assert_eq!(
        load_reading_state(&pdf).0.status,
        Some(ReadingStatus::ToRead)
    );
    let side = folder.path().join(".Paper.pdf.lino.json");
    assert!(fs::read_to_string(&side).unwrap().contains("\"to-read\""));
    // Reading keeps the status the page sends with the place.
    let mut read = state(7, &[(3, "Method")]);
    read.status = Some(ReadingStatus::ToRead);
    save_reading_state(&pdf, read.clone()).unwrap();
    set_reading_status(&pdf, Some(ReadingStatus::Finished)).unwrap();
    let (finished, problem) = load_reading_state(&pdf);
    assert_eq!(problem, None);
    assert_eq!(finished.status, Some(ReadingStatus::Finished));
    assert_eq!(finished.position, read.position);
    assert_eq!(finished.bookmarks, read.bookmarks);
    // Taking it off the list leaves no status in the file.
    set_reading_status(&pdf, None).unwrap();
    assert_eq!(load_reading_state(&pdf).0.status, None);
    assert!(!fs::read_to_string(&side).unwrap().contains("status"));
    assert_eq!(fs::read(&pdf).unwrap(), PDF);
}

#[test]
fn a_note_is_made_once_and_quotes_go_to_its_end() {
    let folder = tempfile::tempdir().unwrap();
    let pdf = folder.path().join("Smith 2020.pdf");
    fs::write(&pdf, PDF).unwrap();
    let note = ensure_note(&pdf).unwrap();
    assert_eq!(note, folder.path().join("Smith 2020.md"));
    let start = fs::read_to_string(&note).unwrap();
    assert!(start.starts_with("# Smith 2020\n"));
    let runtime = DocumentRuntime::default();
    runtime
        .append_to_note(&note, "> first ([p. 2](Smith%202020.pdf#page=2))\n")
        .unwrap();
    // Making it again leaves what the reader wrote.
    fs::write(
        &note,
        format!("{}My thoughts", fs::read_to_string(&note).unwrap()),
    )
    .unwrap();
    ensure_note(&pdf).unwrap();
    runtime.append_to_note(&note, "> second\n").unwrap();
    assert_eq!(
        fs::read_to_string(&note).unwrap(),
        format!("{start}\n> first ([p. 2](Smith%202020.pdf#page=2))\nMy thoughts\n\n> second\n")
    );
    assert_eq!(fs::read(&pdf).unwrap(), PDF);
}

#[test]
fn reading_state_round_trips_beside_the_pdf_and_the_pdf_is_untouched() {
    let folder = tempfile::tempdir().unwrap();
    let pdf = folder.path().join("Paper.pdf");
    fs::write(&pdf, PDF).unwrap();
    assert!(readable(&pdf) && !readable(&folder.path().join("notes.md")));
    assert_eq!(read_pdf(&pdf).unwrap(), PDF);

    save_reading_state(&pdf, state(4, &[(7, "Results"), (2, "")])).unwrap();
    let side = folder.path().join(".Paper.pdf.lino.json");
    assert!(side.is_file());
    let (loaded, problem) = load_reading_state(&pdf);
    assert_eq!(problem, None);
    // Kept in page order.
    assert_eq!(loaded, state(4, &[(2, ""), (7, "Results")]));
    assert_eq!(fs::read(&pdf).unwrap(), PDF);
}

#[test]
fn opening_and_leaving_at_the_start_creates_no_file() {
    let folder = tempfile::tempdir().unwrap();
    let pdf = folder.path().join("a.pdf");
    fs::write(&pdf, PDF).unwrap();
    let mut start = state(1, &[]);
    start.position.as_mut().unwrap().fraction = 0.0;
    save_reading_state(&pdf, start).unwrap();
    assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    assert_eq!(load_reading_state(&pdf), (ReadingState::default(), None));
}

#[test]
fn a_side_file_this_build_cannot_read_is_reported_and_never_replaced() {
    let folder = tempfile::tempdir().unwrap();
    let pdf = folder.path().join("a.pdf");
    fs::write(&pdf, PDF).unwrap();
    let side = folder.path().join(".a.pdf.lino.json");
    for text in [
        r#"{"schema_version": 2, "highlights": []}"#,
        "not json",
        r#"{"schema_version": 1, "position": {"page": 0, "fraction": 0}}"#,
    ] {
        fs::write(&side, text).unwrap();
        let (loaded, problem) = load_reading_state(&pdf);
        assert_eq!(loaded, ReadingState::default());
        assert!(problem.is_some(), "{text}");
        assert!(save_reading_state(&pdf, state(3, &[(3, "")])).is_err());
        assert_eq!(fs::read_to_string(&side).unwrap(), text);
    }
}

#[test]
fn invalid_states_from_the_page_are_refused() {
    let folder = tempfile::tempdir().unwrap();
    let pdf = folder.path().join("a.pdf");
    fs::write(&pdf, PDF).unwrap();
    let mut far = state(2, &[]);
    far.position.as_mut().unwrap().fraction = 1.5;
    assert!(save_reading_state(&pdf, far).is_err());
    assert!(save_reading_state(&pdf, state(2, &[(0, "")])).is_err());
    assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
}
