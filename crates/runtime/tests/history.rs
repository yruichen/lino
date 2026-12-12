use lino_protocol::{
    OpenedDocument, Request, RequestEnvelope, Response, ResponseEnvelope, WireChange,
    PROTOCOL_VERSION,
};
use lino_runtime::DocumentRuntime;
use std::fs;

fn call(runtime: &DocumentRuntime, operation: Request) -> Response {
    let json = serde_json::to_string(&RequestEnvelope {
        protocol_version: PROTOCOL_VERSION,
        request_id: "test".into(),
        operation,
    })
    .unwrap();
    serde_json::from_str::<ResponseEnvelope>(&runtime.dispatch(&json).unwrap())
        .unwrap()
        .result
}

fn save(runtime: &DocumentRuntime, doc: &OpenedDocument, revision: u64, insert: &str) {
    assert!(matches!(
        call(
            runtime,
            Request::ApplyChanges {
                session_id: doc.status.session_id.clone(),
                epoch: doc.status.epoch.clone(),
                sequence: revision.to_string(),
                base_revision: (revision - 1).to_string(),
                changes: vec![WireChange {
                    from: 0,
                    to: 0,
                    insert: insert.into()
                }]
            }
        ),
        Response::Applied { .. }
    ));
    let ticket = match call(
        runtime,
        Request::PrepareSave {
            session_id: doc.status.session_id.clone(),
            epoch: doc.status.epoch.clone(),
            revision: revision.to_string(),
            target: None,
        },
    ) {
        Response::Prepared { ticket } => ticket.ticket_id,
        other => panic!("{other:?}"),
    };
    assert!(matches!(
        call(
            runtime,
            Request::CommitSave {
                session_id: doc.status.session_id.clone(),
                epoch: doc.status.epoch.clone(),
                ticket_id: ticket,
            }
        ),
        Response::Saved { .. }
    ));
}

#[test]
fn each_save_is_kept_and_can_be_read_back() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("notes.md");
    fs::write(&path, "one\n").unwrap();
    let runtime = DocumentRuntime::default();
    runtime
        .configure_history(&directory.path().join("History"))
        .unwrap();
    let doc = runtime.open_file(&path, None).unwrap();
    assert!(runtime.versions(&doc.status.session_id).unwrap().is_empty());

    save(&runtime, &doc, 1, "two\n");
    let versions = runtime.versions(&doc.status.session_id).unwrap();
    assert_eq!(versions.len(), 1);
    assert_eq!(
        runtime
            .read_version(&doc.status.session_id, versions[0].saved)
            .unwrap(),
        "two\none\n"
    );
    assert_eq!(versions[0].bytes, 8);
    assert!(runtime
        .read_version(&doc.status.session_id, versions[0].saved + 1)
        .is_err());
}

#[test]
fn without_history_saving_still_works() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("plain.txt");
    fs::write(&path, "a").unwrap();
    let runtime = DocumentRuntime::default();
    let doc = runtime.open_file(&path, None).unwrap();
    save(&runtime, &doc, 1, "b");
    assert!(runtime.versions(&doc.status.session_id).unwrap().is_empty());
    assert_eq!(fs::read_to_string(&path).unwrap(), "ba");
}
