//! A LaTeX document's project in the window: the main file it compiles with, the
//! sidebar's view of the project, choosing a main file, and going to a line of another
//! project file. The runtime reads the project; this keeps each tab's latest reading and
//! moves the tab's preview to its main file's compile when that changes.
use crate::{
    host::{Host, TabId, TabProject},
    UserEvent,
};
use lino_protocol::LatexFileRole;
use lino_runtime::LatexProject;
use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};
use tao::window::WindowId;

impl Host {
    /// Reads the tab's project again, away from the window's thread.
    pub fn read_project(&mut self, id: TabId) {
        let path = self.document_file(id);
        let boundary = self.root(id).map(PathBuf::from);
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        let Some(path) = path.filter(|_| doc.document.latex) else {
            // Not a LaTeX file on disk (any more): it has no project.
            doc.compile_waiting = false;
            if doc.project.take().is_some() {
                self.shell_update(id, json!({ "project": null, "compile": null }));
                self.release_builds();
            }
            return;
        };
        doc.project_reads += 1;
        let read = doc.project_reads;
        let runtime = self.runtime.clone();
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            let project = runtime
                .latex_project(&path, boundary.as_deref())
                .map(Box::new)
                .map_err(|error| error.message);
            let _ = proxy.send_event(UserEvent::Project(id, read, project));
        });
    }
    /// A reading of the tab's project; an older one than the latest is dropped.
    pub fn project_read(
        &mut self,
        id: TabId,
        read: u64,
        project: Result<Box<LatexProject>, String>,
    ) {
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        if doc.project_reads != read || !doc.document.latex {
            return;
        }
        let project = match project {
            Ok(project) => *project,
            Err(error) => {
                doc.compile_waiting = false;
                return self.report(id, &error);
            }
        };
        // A new main file means another compile: the preview shows that one's result.
        let joined = doc
            .project
            .as_ref()
            .is_none_or(|known| known.main != project.main);
        doc.project = Some(TabProject {
            // Read before the folder moves into the project below.
            bibliographies: project
                .view
                .files
                .iter()
                .filter(|file| file.role == LatexFileRole::Bibliography && !file.missing)
                .filter_map(|file| project.folder.join(&file.path).canonicalize().ok())
                .collect(),
            folder: project.folder,
            main: project.main.clone(),
            candidates: project
                .view
                .candidates
                .iter()
                .cloned()
                .zip(project.candidates)
                .collect(),
            current: project.view.current.clone(),
        });
        let waiting = std::mem::take(&mut doc.compile_waiting);
        self.shell_update(id, json!({ "project": project.view }));
        if joined {
            if let Some(main) = &project.main {
                self.recall_build(main);
            }
            let state = self.joined_state(project.main.as_deref());
            self.compile_state(id, state);
            self.release_builds();
        }
        if waiting {
            self.compile(id);
        }
    }
    /// Files in the window's folder came, went or changed: the sidebar lists them again
    /// and each LaTeX document reads its project again.
    pub fn folder_changed(&mut self, frame: WindowId) {
        self.shell_frame(frame, "refresh()");
        let tabs: Vec<TabId> = self
            .tabs
            .iter()
            .filter(|(_, doc)| doc.frame == frame && doc.document.latex)
            .map(|(id, _)| *id)
            .collect();
        for id in tabs {
            self.read_project(id);
        }
    }
    /// Makes a file the main file of the documents it reads in. `path` is one of the
    /// choices the view listed or a file of the project; `entry` a file of the folder
    /// the sidebar shows.
    pub fn choose_main(&mut self, id: TabId, path: Option<&str>, entry: Option<&str>) {
        let root = self.root(id);
        let Some(project) = self.tabs.get(&id).and_then(|doc| doc.project.as_ref()) else {
            return;
        };
        let chosen = match (path, entry) {
            (Some(path), _) => project
                .candidates
                .iter()
                .find(|(shown, _)| shown == path)
                .map(|(_, path)| path.clone())
                .or_else(|| inside(&project.folder, path)),
            (None, Some(entry)) => root.and_then(|root| inside(Path::new(&root), entry)),
            (None, None) => None,
        };
        if let Some(chosen) = chosen {
            self.set_main(id, &chosen);
        }
    }
    /// Names `engine` in the project main file's `% !TEX program` line, so the project
    /// compiles with it on any computer, then compiles. An open main file changes in its
    /// editor, as a step the user can undo.
    pub fn set_latex_program(&mut self, id: TabId, engine: &str) {
        let Some(main) = self
            .tabs
            .get(&id)
            .and_then(|doc| doc.project.as_ref())
            .and_then(|project| project.main.clone())
        else {
            return;
        };
        let Some(tab) = self.open_tab_of(&main) else {
            return match self.runtime.set_latex_program(&main, engine) {
                Ok(()) => self.compile(id),
                Err(error) => self.report(id, &error.message),
            };
        };
        let Some(session) = self
            .tabs
            .get(&tab)
            .and_then(|doc| doc.document.session.clone())
        else {
            return;
        };
        let refused = self.text(
            "latex.engineRefused",
            "The engine could not be set; the main file can't be edited right now.",
            &[],
        );
        self.call(
            tab,
            "setLatexProgram",
            vec![json!(session), json!(engine)],
            move |host, _, result| {
                if matches!(result, Ok(Value::Bool(true))) {
                    host.compile(id);
                } else {
                    host.report(id, &refused);
                }
            },
        );
    }
    /// Remembers the main file, then every LaTeX document reads its project again.
    fn set_main(&mut self, id: TabId, chosen: &Path) {
        if let Err(error) = self.runtime.choose_latex_main(chosen) {
            return self.report(id, &error.message);
        }
        let pages: Vec<TabId> = self
            .frames
            .values()
            .flat_map(|frame| frame.pages())
            .collect();
        for page in pages {
            self.push_folders(page);
        }
        let tabs: Vec<TabId> = self
            .tabs
            .iter()
            .filter(|(_, doc)| doc.document.latex)
            .map(|(id, _)| *id)
            .collect();
        for id in tabs {
            self.read_project(id);
        }
    }
    /// Opens a file of the tab's project, at a line when one is given.
    pub fn open_project_file(&mut self, id: TabId, path: &str, line: Option<u32>) {
        let Some(file) = self
            .tabs
            .get(&id)
            .and_then(|doc| doc.project.as_ref())
            .and_then(|project| inside(&project.folder, path))
        else {
            return;
        };
        match line {
            Some(line) => self.open_at(id, file, line),
            None => self.open_here(id, file),
        }
    }
    /// Opens a file and shows a line of it: in the tab that has it, else once it opens.
    pub fn open_at(&mut self, id: TabId, path: PathBuf, line: u32) {
        if let Some(tab) = self.open_tab_of(&path) {
            self.open_here(id, path);
            return self.call(tab, "navigateLine", vec![json!(line)], |host, id, _| {
                host.focus_editor(id)
            });
        }
        self.arrival = path.canonicalize().ok().map(|path| (path, line));
        self.open_here(id, path);
    }
}

/// `path` (relative, with `/`) inside `folder`; none when it would leave it.
fn inside(folder: &Path, path: &str) -> Option<PathBuf> {
    let relative = Path::new(path);
    (!path.is_empty()
        && relative
            .components()
            .all(|part| matches!(part, Component::Normal(_))))
    .then(|| folder.join(relative))
}
