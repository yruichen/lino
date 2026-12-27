//! The Papers window: the papers of a folder, their highlights and the flashcards due, in
//! a window of their own beside the documents. It holds one tab with no document. There
//! is one such window; asking for it again brings it forward. What is opened from it goes
//! to the window documents were last worked on in, so the library stays where it is.
use crate::host::{script_string, Host, Initial, Placement, TabId};
use lino_runtime::workspace::WorkspaceRuntime;
use serde_json::json;
use std::{path::Path, sync::Arc};
use tao::window::WindowId;

impl Host {
    pub fn is_library(&self, id: TabId) -> bool {
        self.tabs.get(&id).is_some_and(|tab| tab.library)
    }
    pub fn library_tab(&self) -> Option<TabId> {
        self.tabs
            .iter()
            .find(|(_, tab)| tab.library)
            .map(|(id, _)| *id)
    }
    pub fn library_frame(&self, frame: WindowId) -> bool {
        self.frames
            .get(&frame)
            .is_some_and(|entry| entry.tabs.iter().any(|id| self.is_library(*id)))
    }
    /// The window documents open in: the one last used, else any that holds documents.
    pub fn document_frame(&self) -> Option<WindowId> {
        self.document_recent
            .filter(|frame| self.frames.contains_key(frame))
            .or_else(|| {
                self.frames
                    .keys()
                    .copied()
                    .find(|frame| !self.library_frame(*frame))
            })
    }
    /// Shows the library of `from`'s folder at `view`, opening its window when there is none.
    pub fn open_library(&mut self, from: TabId, view: &str) {
        let root = self.root(from);
        if let Some(id) = self.library_tab() {
            self.show_library_folder(id, root.as_deref());
            if let Some(tab) = self.tabs.get(&id) {
                self.bring_forward(&tab.window);
            }
            // A window still loading opens at the view it was first asked for.
            return self.shell(id, &format!("openLibrary({})", script_string(view)));
        }
        let asked = self
            .pending
            .iter()
            .any(|(_, initial)| matches!(initial, Initial::Library { .. }));
        if !asked {
            let view = view.to_owned();
            self.pending
                .push((Placement::Window, Initial::Library { root, view }));
        }
    }
    fn show_library_folder(&mut self, id: TabId, root: Option<&str>) {
        let Some(root) = root.filter(|root| self.root(id).as_deref() != Some(*root)) else {
            return;
        };
        let Some(frame) = self.tabs.get(&id).map(|tab| tab.frame) else {
            return;
        };
        match WorkspaceRuntime::open(Path::new(root)) {
            Ok(folder) => self.show_folder(frame, Some(Arc::new(folder))),
            Err(error) => eprintln!("library: {}", error.message),
        }
    }
    /// The window's page is ready: it draws the library and reports once it has.
    pub fn begin_library(&mut self, id: TabId, root: Option<&str>, view: &str) {
        let label = self.text("reading.papers", "Papers", &[]);
        if let Some(tab) = self.tabs.get_mut(&id) {
            tab.document.label = Some(label);
        }
        self.show_library_folder(id, root);
        self.fit_menus();
        self.tell_library_what_is_written();
        self.shell(id, &format!("openLibrary({})", script_string(view)));
    }
    /// A highlight dragged or copied from the library is a quotation written for the
    /// document last worked on, so the page knows whether that is LaTeX or Markdown.
    pub fn tell_library_what_is_written(&self) {
        let Some(library) = self.library_tab() else {
            return;
        };
        let latex = self
            .latex_recent
            .and_then(|id| self.tabs.get(&id))
            .is_some_and(|tab| tab.document.latex);
        let citing = if latex { "latex" } else { "markdown" };
        self.shell_update(library, json!({ "citing": citing }));
    }
    pub fn library_shown(&mut self, id: TabId) {
        // The page reports each time it is asked for a view; the window opens once.
        if !self
            .tabs
            .get(&id)
            .is_some_and(|tab| tab.library && tab.opening)
        {
            return;
        }
        self.first_document_attached(id);
        self.focus_editor(id);
        if self.options.verifying {
            self.eval(id, include_str!("../verify/library.js"));
        }
    }
    /// Menu commands in the Papers window: there is no document to act on, so only those
    /// that open, close, find or set something do anything. True when nothing is left to do.
    pub fn library_menu(&self, id: TabId, menu: &str) -> bool {
        self.is_library(id)
            && !matches!(
                menu,
                "close"
                    | "open-folder"
                    | "quick-open"
                    | "command-palette"
                    | "settings"
                    | "show-library"
                    | "find"
                    | "editor:undo"
                    | "editor:redo"
                    | "word-count"
                    | "compact"
                    | "paste-plain"
            )
    }
}
