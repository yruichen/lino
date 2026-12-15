use lino_adapters::workspace::FileWorkspace;
use lino_application::ports::StorageError;
use lino_application::workspace::WorkspacePort;
use lino_protocol::{
    ErrorCode, Request, RequestEnvelope, Response, ResponseEnvelope, PROTOCOL_VERSION,
};
use lino_runtime::{
    workspace::{Mutation, SearchOptions, WorkspaceRuntime},
    DocumentRuntime,
};
use std::{fs, sync::atomic::AtomicBool, sync::Arc, time::Duration};

fn options(text: &str, content: bool) -> SearchOptions {
    SearchOptions {
        text: text.into(),
        content,
        case_sensitive: false,
        regex: false,
        whole_word: false,
        include_hidden: false,
    }
}
fn call(runtime: &DocumentRuntime, operation: Request) -> Response {
    let request = serde_json::to_string(&RequestEnvelope {
        protocol_version: PROTOCOL_VERSION,
        request_id: "fixture".into(),
        operation,
    })
    .unwrap();
    serde_json::from_str::<ResponseEnvelope>(&runtime.dispatch(&request).unwrap())
        .unwrap()
        .result
}

#[test]
fn lazy_listing_and_path_validation_stay_inside_the_granted_root() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("notes")).unwrap();
    fs::write(dir.path().join("z.md"), "hello").unwrap();
    fs::write(dir.path().join(".hidden.md"), "private").unwrap();
    let workspace = FileWorkspace::open(dir.path()).unwrap();
    let list = workspace.list("", false).unwrap();
    assert_eq!(
        list.entries
            .iter()
            .map(|e| e.name.as_str())
            .collect::<Vec<_>>(),
        ["notes", "z.md"]
    );
    assert_eq!(workspace.list("", true).unwrap().entries.len(), 3);
    assert!(matches!(
        workspace.resolve("../escape", true),
        Err(StorageError::Denied)
    ));
    assert!(matches!(
        workspace.resolve(dir.path().to_str().unwrap(), false),
        Err(StorageError::Denied)
    ));
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(dir.path().join("notes"), dir.path().join("alias")).unwrap();
        assert!(matches!(
            workspace.resolve("alias/file.md", true),
            Err(StorageError::UnsupportedFile)
        ));
    }
}
#[test]
fn file_and_directory_mutations_publish_complete_copies_and_never_overwrite_targets() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("notes")).unwrap();
    fs::write(dir.path().join("notes/source.md"), "中文\r\nline\n").unwrap();
    let runtime = DocumentRuntime::default();
    let workspace = WorkspaceRuntime::open(dir.path()).unwrap();
    workspace
        .mutate(&runtime, Mutation::NewFile, "", "new.md")
        .unwrap();
    workspace
        .mutate(&runtime, Mutation::NewDirectory, "", "folder")
        .unwrap();
    workspace
        .mutate(&runtime, Mutation::Copy, "notes", "copied")
        .unwrap();
    assert_eq!(
        fs::read(dir.path().join("copied/source.md")).unwrap(),
        fs::read(dir.path().join("notes/source.md")).unwrap()
    );
    workspace
        .mutate(&runtime, Mutation::Move, "copied", "renamed")
        .unwrap();
    assert!(!dir.path().join("copied").exists());
    let conflict = workspace
        .mutate(
            &runtime,
            Mutation::Move,
            "notes/source.md",
            "renamed/source.md",
        )
        .unwrap_err();
    assert_eq!(conflict.code, ErrorCode::ChangedExternally);
    assert!(dir.path().join("notes/source.md").exists());
    assert!(workspace
        .mutate(&runtime, Mutation::Copy, "notes", "notes/recursive")
        .is_err());
    assert!(workspace
        .mutate(&runtime, Mutation::Move, "", "moved-root")
        .is_err());
}
#[test]
fn incomplete_directory_copy_removes_only_its_staging_output() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("source")).unwrap();
    fs::write(dir.path().join("source/valid.md"), "retained").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(
        dir.path().join("source/valid.md"),
        dir.path().join("source/link"),
    )
    .unwrap();
    #[cfg(not(unix))]
    fs::File::create(dir.path().join("source/huge.md"))
        .unwrap()
        .set_len(65 * 1024 * 1024)
        .unwrap();
    let workspace = WorkspaceRuntime::open(dir.path()).unwrap();
    assert!(workspace
        .mutate(
            &DocumentRuntime::default(),
            Mutation::Copy,
            "source",
            "copy"
        )
        .is_err());
    assert!(!dir.path().join("copy").exists());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    assert_eq!(
        fs::read_to_string(dir.path().join("source/valid.md")).unwrap(),
        "retained"
    );
}
#[test]
fn queries_honor_unicode_regex_case_whole_word_and_cancel_before_or_after_dispatch() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("nested")).unwrap();
    fs::write(
        dir.path().join("nested/中文.md"),
        "\u{feff}Hello helper\r\n你好\rHELLO\n",
    )
    .unwrap();
    fs::write(dir.path().join("binary"), [0, 255]).unwrap();
    fs::write(dir.path().join("figure.pdf"), b"%PDF-1.7 hello").unwrap();
    let workspace = WorkspaceRuntime::open(dir.path()).unwrap();
    let names = workspace.search(1, options("中文", false)).unwrap();
    assert_eq!(names.hits[0].path, "nested/中文.md");
    let mut query = options("hello", true);
    query.whole_word = true;
    let results = workspace.search(2, query.clone()).unwrap();
    assert_eq!(
        results.hits.iter().map(|h| h.line).collect::<Vec<_>>(),
        [1, 3]
    );
    // A binary file or a PDF isn't text to search, not a file that "could not be read".
    assert_eq!(results.skipped, 0);
    query.case_sensitive = true;
    assert!(workspace.search(3, query).unwrap().hits.is_empty());
    let mut regex = options("^你.+$", true);
    regex.regex = true;
    assert_eq!(workspace.search(4, regex).unwrap().hits[0].line, 2);
    let mut invalid = options("[", true);
    invalid.regex = true;
    assert!(workspace.search(5, invalid).is_err());
    workspace.cancel(6);
    assert!(
        workspace
            .search(6, options("hello", true))
            .unwrap()
            .cancelled
    );
    assert!(
        !workspace
            .search(8, options("hello", true))
            .unwrap()
            .cancelled
    );
    assert!(
        workspace
            .search(7, options("hello", true))
            .unwrap()
            .cancelled
    );
}
#[test]
fn active_document_and_save_target_reservations_block_rename_without_data_loss() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("note.md"), "original").unwrap();
    let runtime = DocumentRuntime::default();
    let opened = runtime
        .open_file(&dir.path().join("note.md"), None)
        .unwrap();
    let workspace = WorkspaceRuntime::open(dir.path()).unwrap();
    assert_eq!(
        workspace
            .mutate(&runtime, Mutation::Move, "note.md", "new.md")
            .unwrap_err()
            .code,
        ErrorCode::Busy
    );
    assert_eq!(
        runtime.file_session(&dir.path().join("note.md")).unwrap(),
        Some(opened.status.session_id.clone())
    );
    runtime.abandon_document(&opened.status.session_id).unwrap();
    let target = runtime.save_target(&dir.path().join("note.md")).unwrap();
    assert_eq!(
        workspace
            .mutate(&runtime, Mutation::Move, "note.md", "new.md")
            .unwrap_err()
            .code,
        ErrorCode::Busy
    );
    runtime.release_save_target(target).unwrap();
    workspace
        .mutate(&runtime, Mutation::Move, "note.md", "new.md")
        .unwrap();
    assert_eq!(
        fs::read_to_string(dir.path().join("new.md")).unwrap(),
        "original"
    );
}
#[test]
fn reattach_and_close_are_scoped_to_one_document_and_duplicate_files_have_one_writer() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("one.md"), "one").unwrap();
    fs::write(dir.path().join("two.md"), "two").unwrap();
    let runtime = DocumentRuntime::default();
    let one = runtime.open_file(&dir.path().join("one.md"), None).unwrap();
    let two = runtime.open_file(&dir.path().join("two.md"), None).unwrap();
    assert_eq!(
        runtime
            .open_file(&dir.path().join("one.md"), None)
            .unwrap_err()
            .code,
        ErrorCode::Busy
    );
    #[cfg(unix)]
    {
        fs::hard_link(dir.path().join("one.md"), dir.path().join("alias.md")).unwrap();
        assert_eq!(
            runtime.file_session(&dir.path().join("alias.md")).unwrap(),
            Some(one.status.session_id.clone())
        );
        assert_eq!(
            runtime
                .open_file(&dir.path().join("alias.md"), None)
                .unwrap_err()
                .code,
            ErrorCode::Busy
        );
    }
    let renewed = runtime.reattach_document(&one.status.session_id).unwrap();
    assert_ne!(one.status.epoch, renewed.status.epoch);
    assert!(
        matches!(call(&runtime, Request::Status { session_id: two.status.session_id.clone() }), Response::Status { status } if status.epoch == two.status.epoch)
    );
    assert!(matches!(
        call(
            &runtime,
            Request::Close {
                session_id: renewed.status.session_id,
                epoch: renewed.status.epoch,
                revision: renewed.status.revision,
                discard: false
            }
        ),
        Response::Closed
    ));
    assert_eq!(
        runtime
            .document_path(&two.status.session_id)
            .unwrap()
            .unwrap(),
        dir.path()
            .join("two.md")
            .canonicalize()
            .unwrap()
            .to_str()
            .unwrap()
    );
}
#[test]
fn save_as_targets_have_independent_idempotent_leases_and_pending_saves_reserve_the_writer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("target.md");
    fs::write(&path, "original").unwrap();
    let runtime = DocumentRuntime::default();
    let workspace = WorkspaceRuntime::open(dir.path()).unwrap();
    let first = runtime.save_target(&path).unwrap();
    let second = runtime.save_target(&path).unwrap();
    assert_ne!(first.reservation_id, second.reservation_id);
    runtime.release_save_target(first.clone()).unwrap();
    runtime.release_save_target(first).unwrap();
    assert_eq!(
        workspace
            .mutate(&runtime, Mutation::Move, "target.md", "renamed.md")
            .unwrap_err()
            .code,
        ErrorCode::Busy
    );
    let doc = runtime.new_document(None).unwrap();
    let prepared = call(
        &runtime,
        Request::PrepareSave {
            session_id: doc.status.session_id.clone(),
            epoch: doc.status.epoch.clone(),
            revision: doc.status.revision.clone(),
            target: Some(second.clone()),
        },
    );
    let Response::Prepared { ticket } = prepared else {
        panic!("expected a real save ticket")
    };
    assert_eq!(
        runtime.open_file(&path, None).unwrap_err().code,
        ErrorCode::Busy
    );
    assert_eq!(
        runtime.file_session(&path).unwrap(),
        Some(doc.status.session_id.clone())
    );
    assert!(matches!(
        call(
            &runtime,
            Request::AbortSave {
                session_id: doc.status.session_id,
                epoch: doc.status.epoch,
                ticket_id: ticket.ticket_id
            }
        ),
        Response::Aborted
    ));
    runtime.release_save_target(second).unwrap();
    workspace
        .mutate(&runtime, Mutation::Move, "target.md", "renamed.md")
        .unwrap();
    assert_eq!(
        fs::read_to_string(dir.path().join("renamed.md")).unwrap(),
        "original"
    );
    let legacy: lino_protocol::SaveTarget =
        serde_json::from_str(r#"{"file_ref":"1","expected_version":null,"label":"old.md"}"#)
            .unwrap();
    assert!(legacy.reservation_id.is_none());
}
#[test]
fn recursive_watcher_invalidates_once_until_the_next_read_and_releases_on_unwatch() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("nested")).unwrap();
    let workspace = WorkspaceRuntime::open(dir.path()).unwrap();
    let (send, receive) = std::sync::mpsc::channel();
    workspace
        .watch(Arc::new(move || {
            let _ = send.send(());
        }))
        .unwrap();
    fs::write(dir.path().join("nested/a.md"), "first").unwrap();
    receive.recv_timeout(Duration::from_secs(5)).unwrap();
    workspace.list("nested", false).unwrap();
    fs::write(dir.path().join("nested/a.md"), "second").unwrap();
    receive.recv_timeout(Duration::from_secs(5)).unwrap();
    workspace.unwatch();
}

#[test]
fn note_links_find_the_nearest_markdown_note_by_name_or_path() {
    let dir = tempfile::tempdir().unwrap();
    for folder in ["a/b", "Projects", ".hidden"] {
        fs::create_dir_all(dir.path().join(folder)).unwrap();
    }
    for file in [
        "a/b/Plan.md",
        "a/Plan.markdown",
        "Projects/Plan.md",
        ".hidden/Secret.md",
        "Reading list.md",
        "Plan.txt",
        "Notes.MD",
    ] {
        fs::write(dir.path().join(file), "x").unwrap();
    }
    let workspace = WorkspaceRuntime::open(dir.path()).unwrap();
    let found = |name: &str| {
        workspace.find_note(name).unwrap().map(|path| {
            std::path::Path::new(&path)
                .strip_prefix(dir.path().canonicalize().unwrap())
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/")
        })
    };
    // The shallowest match wins, then the first by path.
    assert_eq!(found("plan").as_deref(), Some("Projects/Plan.md"));
    assert_eq!(found("A/Plan").as_deref(), Some("a/Plan.markdown"));
    assert_eq!(found("b/plan.md").as_deref(), Some("a/b/Plan.md"));
    assert_eq!(found("Reading List").as_deref(), Some("Reading list.md"));
    assert_eq!(found("notes").as_deref(), Some("Notes.MD"));
    assert_eq!(found("Secret"), None, "hidden folders are left out");
    assert_eq!(found("Missing"), None);
    assert_eq!(found("../Plan"), None);
    // Suggestions list every note without its extension, sorted, hidden folders left out.
    assert_eq!(
        workspace.notes().unwrap(),
        (
            vec![
                "a/b/Plan".to_owned(),
                "a/Plan".to_owned(),
                "Notes".to_owned(),
                "Projects/Plan".to_owned(),
                "Reading list".to_owned(),
            ],
            false
        )
    );
}

#[test]
fn backlinks_list_the_notes_that_link_here() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(dir.path().join("Projects")).unwrap();
    fs::create_dir_all(dir.path().join("Archive")).unwrap();
    for (file, text) in [
        ("Projects/Plan.md", "# Plan\n"),
        ("Archive/Plan.md", "# Old plan\n"),
        (
            "Inbox.md",
            "Intro\nNext, see [[Plan|the plan]] for dates.\n[[Plan]] again\n",
        ),
        ("Projects/Status.md", "Done: [[Plan#Goals]]"),
        ("Archive/Notes.md", "Older: [[Plan]]"),
        ("Code.md", "```\n[[Plan]]\n```\n`[[Plan]]`"),
        ("Exact.markdown", "By path: [[projects/plan]]"),
        ("Plan.txt", "[[Plan]]"),
    ] {
        fs::write(dir.path().join(file), text).unwrap();
    }
    let workspace = WorkspaceRuntime::open(dir.path()).unwrap();
    let links = |note: &str| {
        let (links, truncated) = workspace
            .backlinks(&dir.path().join(note), &AtomicBool::new(false))
            .unwrap();
        assert!(!truncated);
        links
            .into_iter()
            .map(|link| {
                let path = std::path::Path::new(&link.path)
                    .strip_prefix(dir.path().canonicalize().unwrap())
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                (path, link.line, link.preview)
            })
            .collect::<Vec<_>>()
    };
    // `[[Plan]]` beside Archive/Plan.md names that one; elsewhere the nearest, which
    // ties on depth and goes to the first by path: Archive/Plan.md.
    assert_eq!(
        links("Archive/Plan.md"),
        vec![
            (
                "Archive/Notes.md".to_owned(),
                1,
                "Older: [[Plan]]".to_owned()
            ),
            (
                "Inbox.md".to_owned(),
                2,
                "Next, see [[Plan|the plan]] for dates.".to_owned()
            ),
        ]
    );
    assert_eq!(
        links("Projects/Plan.md"),
        vec![
            (
                "Exact.markdown".to_owned(),
                1,
                "By path: [[projects/plan]]".to_owned()
            ),
            (
                "Projects/Status.md".to_owned(),
                1,
                "Done: [[Plan#Goals]]".to_owned()
            ),
        ]
    );
    assert!(links("Inbox.md").is_empty());
    assert!(workspace
        .backlinks(
            std::path::Path::new("/elsewhere/Plan.md"),
            &AtomicBool::new(false)
        )
        .unwrap()
        .0
        .is_empty());
}

#[test]
fn a_missing_note_is_made_where_its_link_points() {
    let dir = tempfile::tempdir().unwrap();
    let made = lino_runtime::workspace::create_note(dir.path(), "Reading list").unwrap();
    assert_eq!(made, dir.path().join("Reading list.md"));
    assert_eq!(fs::read_to_string(&made).unwrap(), "");
    // Folders in the link are made too; an existing note is kept as it is.
    let nested = lino_runtime::workspace::create_note(dir.path(), "Projects/Plan.md").unwrap();
    assert_eq!(nested, dir.path().join("Projects").join("Plan.md"));
    fs::write(&nested, "keep").unwrap();
    assert_eq!(
        lino_runtime::workspace::create_note(dir.path(), "./Projects//Plan").unwrap(),
        nested
    );
    assert_eq!(fs::read_to_string(&nested).unwrap(), "keep");
    fs::write(dir.path().join("Old.markdown"), "old").unwrap();
    assert_eq!(
        lino_runtime::workspace::create_note(dir.path(), "Old").unwrap(),
        dir.path().join("Old.markdown")
    );
    for name in ["", "../Escape", "C:/Windows/x", "a/../b"] {
        assert!(
            lino_runtime::workspace::create_note(dir.path(), name).is_err(),
            "{name}"
        );
    }
    assert!(!dir.path().parent().unwrap().join("Escape.md").exists());
}

#[test]
fn card_notes_are_the_notes_that_may_hold_flashcards() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(dir.path().join("Biology")).unwrap();
    for (file, text) in [
        ("Biology/Cells.md", "Mitochondria :: the powerhouse\n"),
        ("German.md", "der Hund ::: the dog\n"),
        ("Cloze.md", "The {{c1::heart}} pumps blood\n"),
        ("Question.md", "What is 2 + 2?\n?\nFour\n"),
        ("Plain.md", "Nothing here: just a colon, and C++::std\n"),
        ("Cards.txt", "Not a note :: at all\n"),
    ] {
        fs::write(dir.path().join(file), text).unwrap();
    }
    let workspace = WorkspaceRuntime::open(dir.path()).unwrap();
    let found = workspace.card_notes(&AtomicBool::new(false)).unwrap();
    assert!(!found.truncated);
    assert_eq!(
        found
            .notes
            .iter()
            .map(|note| (note.relative.as_str(), note.name.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("Biology/Cells.md", "Cells.md"),
            ("Cloze.md", "Cloze.md"),
            ("German.md", "German.md"),
            ("Question.md", "Question.md"),
        ]
    );
    assert!(found.notes[0].path.ends_with("Cells.md"));
    assert_eq!(found.notes[2].text, "der Hund ::: the dog\n");
}

#[test]
fn a_new_latex_project_is_a_folder_ready_to_compile() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("Papers")).unwrap();
    let runtime = DocumentRuntime::default();
    let workspace = WorkspaceRuntime::open(dir.path()).unwrap();
    let main = workspace
        .new_latex_project(&runtime, "Papers/Graph Search", "thesis")
        .unwrap();
    assert_eq!(main, "Papers/Graph Search/main.tex");
    let project = dir.path().join("Papers/Graph Search");
    let text = fs::read_to_string(project.join("main.tex")).unwrap();
    assert!(text.contains("\\title{Graph Search}"));
    assert!(text.contains("\\include{chapters/introduction}"));
    assert!(project.join("chapters/conclusion.tex").is_file());
    assert!(project.join("figures").is_dir());
    assert!(fs::read_to_string(project.join("refs.bib"))
        .unwrap()
        .contains("@book{knuth1984,"));
    // Nothing is ever replaced, and nothing half-made is left behind.
    assert!(workspace
        .new_latex_project(&runtime, "Papers/Graph Search", "article")
        .is_err());
    assert!(workspace
        .new_latex_project(&runtime, "Papers/Other", "letter")
        .is_err());
    let mut names: Vec<String> = fs::read_dir(dir.path().join("Papers"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, ["Graph Search"]);
}
