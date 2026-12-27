//! The literature library: made in its folder when the first paper is added, with a copy of
//! each PDF and what was kept beside it, and never written over when it cannot be read.
use lino_protocol::{ReadingHighlight, ReadingRect, ReadingState};
use lino_runtime::{
    literature::{Detail, Refusal},
    reading, DocumentRuntime,
};
use std::{fs, path::PathBuf};

struct Desk {
    _folder: tempfile::TempDir,
    root: PathBuf,
}

impl Desk {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        fs::create_dir(root.join("Downloads")).unwrap();
        Self {
            _folder: folder,
            root,
        }
    }
    fn runtime(&self) -> DocumentRuntime {
        let runtime = DocumentRuntime::default();
        runtime.configure_literature(
            &self.root.join("literature.json"),
            Some(self.root.join("Library")),
        );
        runtime
    }
    fn pdf(&self, name: &str, contents: &str) -> PathBuf {
        let path = self.root.join("Downloads").join(name);
        fs::write(&path, format!("%PDF-1.4 {contents}")).unwrap();
        path
    }
}

fn marked() -> ReadingState {
    ReadingState {
        highlights: vec![ReadingHighlight {
            id: "a".into(),
            page: 2,
            rects: vec![ReadingRect {
                x: 0.1,
                y: 0.2,
                width: 0.3,
                height: 0.02,
            }],
            text: "A marked passage.".into(),
            comment: None,
        }],
        ..Default::default()
    }
}

#[test]
fn a_pdf_is_copied_in_with_its_highlights_and_note() {
    let desk = Desk::new();
    let runtime = desk.runtime();
    assert!(runtime.paper_list().papers.is_empty());
    assert!(!desk.root.join("Library").exists());

    let pdf = desk.pdf("deep_nets.pdf", "one");
    reading::save_reading_state(&pdf, marked()).unwrap();
    reading::ensure_note(&pdf).unwrap();
    let added = runtime.add_pdf(&pdf).unwrap();
    assert!(!added.present);

    let list = runtime.paper_list();
    let row = &list.papers[0];
    assert_eq!(row.title.as_deref(), Some("deep nets"));
    assert!(row.note && row.highlights == 1 && !row.identified);
    let copy = PathBuf::from(row.path.as_ref().unwrap());
    assert!(copy.starts_with(desk.root.join("Library").join("Papers")));
    assert!(runtime.in_library(&copy) && !runtime.in_library(&pdf));
    assert_eq!(fs::read(&copy).unwrap(), fs::read(&pdf).unwrap());
    assert_eq!(
        runtime.highlight_list().unwrap().highlights[0].text,
        "A marked passage."
    );

    // Moving the original away changes nothing, and the same contents are not kept twice.
    fs::rename(&pdf, desk.root.join("moved.pdf")).unwrap();
    let again = runtime.add_pdf(&desk.root.join("moved.pdf")).unwrap();
    assert!(again.present && again.id == added.id);
    // Another PDF of the same name gets a folder of its own.
    runtime.add_pdf(&desk.pdf("deep_nets.pdf", "two")).unwrap();
    assert!(desk
        .root
        .join("Library/Papers/deep_nets 2/deep_nets.pdf")
        .is_file());
    // What is not a PDF is refused and leaves nothing behind.
    fs::write(desk.root.join("fake.pdf"), "text").unwrap();
    assert!(runtime.add_pdf(&desk.root.join("fake.pdf")).is_err());
    assert_eq!(
        fs::read_dir(desk.root.join("Library/Papers"))
            .unwrap()
            .count(),
        2
    );

    // Another run finds the library where it was left.
    assert_eq!(desk.runtime().paper_list().papers.len(), 2);
}

#[test]
fn a_read_pdf_is_known_by_its_identifier_and_its_details() {
    let desk = Desk::new();
    let runtime = desk.runtime();
    let pdf = desk.pdf("scan.pdf", "x");
    let id = runtime.add_pdf(&pdf).unwrap().id;
    let text = "Journal. https://doi.org/10.1000/abc.";
    assert_eq!(
        runtime.paper_read(id, text).unwrap(),
        (id, Some("10.1000/abc".into()))
    );
    runtime
        .describe_paper(
            id,
            "@article{lee2021, author = {Lee, Bo}, title = {On Things}, year = 2021, doi = {10.1000/abc}}",
        )
        .unwrap()
        .unwrap();
    // The original, still in its folder, is recognised as the paper the library has.
    let identity = runtime.identify_paper(&pdf, text);
    let entry = identity.entry.unwrap();
    assert!(identity.kept);
    assert_eq!((entry.id, entry.key.as_str()), (id, "lee2021"));
    // The library's own copy is known even when it names nothing.
    let copy = PathBuf::from(runtime.paper_list().papers[0].path.clone().unwrap());
    assert_eq!(runtime.identify_paper(&copy, "").entry.unwrap().id, id);

    runtime
        .edit_paper(id, Detail::Authors, "Lee, Bo; Knuth, Donald E.")
        .unwrap()
        .unwrap();
    assert_eq!(
        runtime.edit_paper(id, Detail::Key, "no good").unwrap(),
        Err(Refusal::KeyUnusable)
    );
    let entry = runtime.library_entry("lee2021").unwrap();
    assert!(entry.contains("author = {Lee, Bo and Knuth, Donald E.}"));
    assert!(runtime.library_entry("absent").is_none());
    // The same paper by its identifier is not added twice.
    let again = runtime
        .add_entry("@misc{other, doi = {10.1000/ABC}, title = {T}}")
        .unwrap()
        .unwrap();
    assert!(again.present && again.id == id);
}

#[test]
fn collections_and_tags_stay_with_the_library() {
    let desk = Desk::new();
    let runtime = desk.runtime();
    let bib = desk.root.join("refs.bib");
    fs::write(
        &bib,
        "@book{a, title = {A}, keywords = {logic}}\n@book{b, title = {B}}\n",
    )
    .unwrap();
    assert_eq!(runtime.import_bibliography(&bib).unwrap(), (2, 0));
    assert_eq!(runtime.import_bibliography(&bib).unwrap(), (0, 2));
    let topic = runtime.add_collection("Logic").unwrap().unwrap();
    let first = runtime.paper_list().papers[0].id;
    runtime.place_paper(first, topic, true).unwrap().unwrap();
    runtime
        .tag_paper(first, &["logic".into(), "to cite".into()])
        .unwrap()
        .unwrap();

    let again = desk.runtime();
    let list = again.paper_list();
    assert_eq!(list.collections[0].name, "Logic");
    assert_eq!(list.papers[0].tags, ["logic", "to cite"]);
    let out = desk.root.join("out.bib");
    again.export_bibliography(&out, Some(topic)).unwrap();
    assert_eq!(
        fs::read_to_string(&out).unwrap(),
        "@book{a,\n  title = {A},\n  keywords = {logic, to cite}\n}\n"
    );
    again.remove_collection(topic).unwrap();
    again.remove_paper(first).unwrap();
    assert_eq!(again.paper_list().papers.len(), 1);
}

#[test]
fn an_earlier_versions_references_are_the_first_papers() {
    let desk = Desk::new();
    let runtime = desk.runtime();
    let bib = desk.root.join("library.bib");
    let text = "@book{knuth1984, title = {The TeXbook}, author = {Knuth, Donald E.}}\n";
    fs::write(&bib, text).unwrap();
    let current = runtime
        .configure_preferences(&desk.root.join("settings.json"), None, None)
        .unwrap();
    let mut values = current.values.clone();
    values.library_path = bib.to_string_lossy().into_owned();
    runtime
        .update_preferences(&current.revision, values)
        .unwrap();

    // Listed and citable at once, though no folder has been made.
    assert_eq!(runtime.paper_list().papers[0].key, "knuth1984");
    assert!(runtime.library_entry("knuth1984").is_some());
    assert!(!desk.root.join("Library").exists());
    // The first change makes the library with them in it; the file is left as it was.
    runtime.add_collection("Books").unwrap();
    fs::write(&bib, "").unwrap();
    assert_eq!(desk.runtime().paper_list().papers[0].key, "knuth1984");
}

#[test]
fn a_library_that_cannot_be_read_is_left_alone() {
    let desk = Desk::new();
    let runtime = desk.runtime();
    runtime.add_collection("One").unwrap();
    let file = desk.root.join("Library/library.json");
    let newer = "{\"schema_version\": 2, \"shelves\": []}";
    fs::write(&file, newer).unwrap();
    assert!(runtime.paper_list().problem.is_some());
    assert!(runtime.add_collection("Two").is_err());
    assert!(runtime.add_pdf(&desk.pdf("a.pdf", "x")).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), newer);
    // A new one is started beside it.
    runtime.start_library(&desk.root.join("Library")).unwrap();
    runtime.add_collection("Two").unwrap();
    assert_eq!(runtime.library_folder(), Some(desk.root.join("Library 2")));
    assert_eq!(fs::read_to_string(&file).unwrap(), newer);
    let file = desk.root.join("Library 2/library.json");

    // One that moved is not started over; it is found again where it went.
    fs::remove_file(&file).unwrap();
    assert!(runtime.add_collection("Two").is_err());
    assert!(!file.exists());
    let elsewhere = desk.root.join("Elsewhere");
    runtime.use_library_folder(&elsewhere).unwrap();
    runtime.add_collection("Two").unwrap();
    assert_eq!(desk.runtime().library_folder(), Some(elsewhere));
}
