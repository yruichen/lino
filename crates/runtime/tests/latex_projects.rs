use lino_adapters::storage::FileStorage;
use lino_application::{
    compile::{CompileError, CompileOutcome, CompileProfile, CompileRequest},
    ports::{CompilerPort, StoragePort},
};
use lino_protocol::{
    CompileProfile as WireProfile, LatexFileRole, LatexMainReason, Request, RequestEnvelope,
    Response, ResponseEnvelope, WireChange, PROTOCOL_VERSION,
};
use lino_runtime::DocumentRuntime;
use std::{
    fs,
    path::Path,
    sync::{atomic::AtomicBool, Arc},
};

struct IdleCompiler;
impl CompilerPort for IdleCompiler {
    fn compile(
        &self,
        _request: &CompileRequest,
        _cancelled: &AtomicBool,
    ) -> Result<CompileOutcome, CompileError> {
        Err(CompileError::Cancelled)
    }
}

fn runtime() -> Arc<DocumentRuntime> {
    let resources = Arc::new(FileStorage::default());
    let storage: Arc<dyn StoragePort> = resources.clone();
    Arc::new(DocumentRuntime::with_compiler(
        resources,
        storage,
        Arc::new(IdleCompiler),
    ))
}

fn write(folder: &Path, files: &[(&str, &str)]) {
    for (name, text) in files {
        let path = folder.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
}

const THESIS: &str = "% !TEX program = lualatex\n\\documentclass{book}\n\\begin{document}\n\\input{chapters/intro}\n\\bibliography{refs}\n\\end{document}\n";

#[test]
fn a_chapter_belongs_to_the_main_file_that_reads_it() {
    let folder = tempfile::tempdir().unwrap();
    write(
        folder.path(),
        &[
            ("thesis.tex", THESIS),
            (
                "chapters/intro.tex",
                "\\chapter{Intro}\\label{ch:intro}\n\\section{Why} \\cite{Knuth1984}\n",
            ),
            (
                "refs.bib",
                "@book{knuth1984, title = {The {\\TeX}book}, author = {Knuth, Donald}, year = 1984}\n\n@misc{unused, title = {Never cited}}\n",
            ),
            // A document of its own that does not read the chapter.
            ("notes.tex", "\\documentclass{article}\n"),
        ],
    );
    let runtime = runtime();
    let project = runtime
        .latex_project(
            &folder.path().join("chapters/intro.tex"),
            Some(folder.path()),
        )
        .unwrap();
    let view = &project.view;
    assert_eq!(view.reason, LatexMainReason::Found);
    assert_eq!(view.main.as_deref(), Some("thesis.tex"));
    assert_eq!(view.current, "chapters/intro.tex");
    assert_eq!(
        project.main.unwrap(),
        folder.path().join("thesis.tex").canonicalize().unwrap()
    );
    assert_eq!(
        view.files
            .iter()
            .map(|file| (file.path.as_str(), file.role))
            .collect::<Vec<_>>(),
        [
            ("thesis.tex", LatexFileRole::Main),
            ("chapters/intro.tex", LatexFileRole::Source),
            ("refs.bib", LatexFileRole::Bibliography),
        ]
    );
    assert_eq!(
        view.sections
            .iter()
            .map(|section| (section.title.as_str(), section.level))
            .collect::<Vec<_>>(),
        [("Intro", 1), ("Why", 2)]
    );
    assert_eq!(view.labels[0].name, "ch:intro");
    assert_eq!(view.citations[0].key, "knuth1984");
    assert_eq!(view.citations[0].title.as_deref(), Some("The TeXbook"));
    // What the hover card and ⌘-click need, and which entries the paper cites.
    assert_eq!(
        view.citations
            .iter()
            .map(|c| (
                c.key.as_str(),
                c.author.as_deref(),
                c.year.as_deref(),
                c.line,
                c.cited
            ))
            .collect::<Vec<_>>(),
        [
            ("knuth1984", Some("Knuth"), Some("1984"), 1, true),
            ("unused", None, None, 3, false),
        ]
    );
    assert_eq!(view.cited, ["Knuth1984"]);
    // The chapter is drawn with the macros its main file's preamble defines.
    assert!(view.preamble.contains("\\documentclass{book}"));
    assert!(!view.preamble.contains("\\begin{document}"));
    // A chapter counts its own words; only the main file carries the others' text.
    assert!(view.included.is_empty());

    // The main file carries the text of what it reads in, so its count is the whole paper's.
    let head = runtime
        .latex_project(&folder.path().join("thesis.tex"), Some(folder.path()))
        .unwrap();
    assert_eq!(
        head.view
            .included
            .iter()
            .map(|file| (file.path.as_str(), file.text.as_str()))
            .collect::<Vec<_>>(),
        [(
            "chapters/intro.tex",
            "\\chapter{Intro}\\label{ch:intro}\n\\section{Why} \\cite{Knuth1984}\n"
        )]
    );

    // The main file is its own project's head.
    let own = runtime
        .latex_project(&folder.path().join("notes.tex"), Some(folder.path()))
        .unwrap();
    assert_eq!(own.view.reason, LatexMainReason::Itself);
    assert_eq!(own.view.main.as_deref(), Some("notes.tex"));
    assert_eq!(own.view.preamble, "");
}

#[test]
fn a_root_comment_and_a_choice_decide_between_main_files() {
    let folder = tempfile::tempdir().unwrap();
    write(
        folder.path(),
        &[
            ("paper.tex", "\\documentclass{article}\n\\input{body}\n"),
            ("slides.tex", "\\documentclass{beamer}\n\\input{body}\n"),
            ("body.tex", "\\section{Shared}\n"),
            ("loose.tex", "\\section{Alone}\n"),
            (
                "pointed.tex",
                "% !TEX root = paper.tex\n\\section{Pointed}\n",
            ),
        ],
    );
    let runtime = runtime();
    let data = tempfile::tempdir().unwrap();
    runtime
        .configure_navigation(&data.path().join("navigation.json"), vec![])
        .unwrap();
    let body = folder.path().join("body.tex");
    let project = runtime.latex_project(&body, Some(folder.path())).unwrap();
    assert_eq!(project.view.reason, LatexMainReason::Choice);
    assert_eq!(project.main, None);
    assert_eq!(project.view.candidates, ["paper.tex", "slides.tex"]);

    runtime
        .choose_latex_main(&folder.path().join("slides.tex"))
        .unwrap();
    let chosen = runtime.latex_project(&body, Some(folder.path())).unwrap();
    assert_eq!(chosen.view.reason, LatexMainReason::Chosen);
    assert_eq!(chosen.view.main.as_deref(), Some("slides.tex"));
    assert!(chosen.view.candidates.is_empty());

    let pointed = runtime
        .latex_project(&folder.path().join("pointed.tex"), Some(folder.path()))
        .unwrap();
    assert_eq!(pointed.view.reason, LatexMainReason::Comment);
    assert_eq!(pointed.view.main.as_deref(), Some("paper.tex"));

    let loose = runtime
        .latex_project(&folder.path().join("loose.tex"), Some(folder.path()))
        .unwrap();
    assert_eq!(loose.view.reason, LatexMainReason::Alone);
    assert_eq!(loose.view.main.as_deref(), Some("loose.tex"));
}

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

#[test]
fn a_chapter_compiles_its_main_file_with_the_open_files_unsaved_text() {
    let folder = tempfile::tempdir().unwrap();
    write(
        folder.path(),
        &[
            ("thesis.tex", THESIS),
            ("chapters/intro.tex", "\\chapter{Intro}\n"),
            ("chapters/other.tex", "saved\n"),
        ],
    );
    let runtime = runtime();
    let chapter = runtime
        .open_file(&folder.path().join("chapters/intro.tex"), None)
        .unwrap();
    let other = runtime
        .open_file(&folder.path().join("chapters/other.tex"), None)
        .unwrap();
    for (doc, text) in [(&chapter, "% edited\n"), (&other, "unsaved ")] {
        assert!(matches!(
            call(
                &runtime,
                Request::ApplyChanges {
                    session_id: doc.status.session_id.clone(),
                    epoch: doc.status.epoch.clone(),
                    sequence: "1".into(),
                    base_revision: "0".into(),
                    changes: vec![WireChange {
                        from: 0,
                        to: 0,
                        insert: text.into()
                    }]
                }
            ),
            Response::Applied { .. }
        ));
    }
    let main = folder.path().join("thesis.tex");
    let job = runtime
        .begin_project_compile(
            &chapter.status.session_id,
            &chapter.status.epoch,
            &main,
            WireProfile::LatexmkXelatex,
        )
        .unwrap();
    let request = job.request();
    assert_eq!(request.place.root, main.canonicalize().unwrap());
    assert_eq!(request.place.source_path, "chapters/intro.tex");
    assert_eq!(request.source.text(), "% edited\n\\chapter{Intro}\n");
    assert_eq!(
        request
            .place
            .overlays
            .iter()
            .map(|(path, text)| (path.as_str(), text.text()))
            .collect::<Vec<_>>(),
        [("chapters/other.tex", "unsaved saved\n")]
    );
    // The main file names its engine for every document that compiles it.
    assert_eq!(request.profile, CompileProfile::LatexmkLualatex);
    // The same main file is the same project, whichever document asks.
    let again = runtime
        .begin_project_compile(
            &other.status.session_id,
            &other.status.epoch,
            &main,
            WireProfile::LatexmkXelatex,
        )
        .unwrap();
    assert_eq!(again.request().project_id, request.project_id);

    let elsewhere = tempfile::tempdir().unwrap();
    write(elsewhere.path(), &[("main.tex", THESIS)]);
    assert!(runtime
        .begin_project_compile(
            &chapter.status.session_id,
            &chapter.status.epoch,
            &elsewhere.path().join("main.tex"),
            WireProfile::LatexmkXelatex,
        )
        .is_err());
}

#[test]
fn my_library_offers_what_the_project_lacks_and_an_entry_is_added_to_a_closed_bib() {
    let folder = tempfile::tempdir().unwrap();
    let elsewhere = tempfile::tempdir().unwrap();
    write(
        folder.path(),
        &[
            ("thesis.tex", THESIS),
            ("chapters/intro.tex", "\\chapter{Intro}\n"),
            (
                "refs.bib",
                "\u{feff}@book{knuth1984, title = {The {\\TeX}book}}\n",
            ),
        ],
    );
    let library = elsewhere.path().join("library.bib");
    fs::write(
        &library,
        "@string{jcp = \"J. Chem. Phys.\"}\n@article{Smith2020, title = {A Study}, journal = jcp}\n@book{KNUTH1984, title = {Duplicate}}\n",
    )
    .unwrap();
    let runtime = runtime();
    let thesis = folder.path().join("thesis.tex");
    assert!(runtime
        .latex_project(&thesis, Some(folder.path()))
        .unwrap()
        .view
        .library
        .is_empty());
    let current = runtime
        .configure_preferences(&elsewhere.path().join("settings.json"), None, None)
        .unwrap();
    let mut values = current.values.clone();
    values.library_path = library.to_string_lossy().into_owned();
    runtime
        .update_preferences(&current.revision, values)
        .unwrap();
    // Keys the project has already, in any letter case, are not offered again.
    let view = runtime
        .latex_project(&thesis, Some(folder.path()))
        .unwrap()
        .view;
    assert_eq!(
        view.library
            .iter()
            .map(|citation| (citation.key.as_str(), citation.title.as_deref()))
            .collect::<Vec<_>>(),
        [("Smith2020", Some("A Study"))]
    );

    let refs = folder.path().join("refs.bib");
    let lino_runtime::library::Adoption::Append(added) = lino_runtime::library::adopt(
        &runtime.bibliography_text(&library).unwrap(),
        "Smith2020",
        &runtime.bibliography_text(&refs).unwrap(),
    ) else {
        panic!("expected an entry to add");
    };
    runtime.append_to_bibliography(&refs, &added).unwrap();
    assert_eq!(
        fs::read_to_string(&refs).unwrap(),
        "\u{feff}@book{knuth1984, title = {The {\\TeX}book}}\n\n@string{jcp = \"J. Chem. Phys.\"}\n\n@article{Smith2020, title = {A Study}, journal = jcp}\n"
    );
    // The project now cites it from its own file, so the library offers nothing more.
    assert!(runtime
        .latex_project(&thesis, Some(folder.path()))
        .unwrap()
        .view
        .library
        .is_empty());

    // An open bibliography is changed through its editor, not on disk.
    runtime.open_file(&refs, None).unwrap();
    let before = fs::read(&refs).unwrap();
    assert!(runtime
        .append_to_bibliography(&refs, "@book{x, title={X}}\n")
        .is_err());
    assert_eq!(fs::read(&refs).unwrap(), before);
}
