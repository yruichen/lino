//! The Papers tab: the literature library, its highlights and the flashcards due, in a tab
//! of the window like any document (decision 0029). A window has one at most; asking for it
//! again shows it. What is opened from it opens beside it.
use crate::host::{script_string, Host, Initial, Placement, TabId};
use serde_json::json;
use tao::window::WindowId;

impl Host {
    pub fn is_library(&self, id: TabId) -> bool {
        self.tabs.get(&id).is_some_and(|tab| tab.library)
    }
    /// Every window's Papers tab.
    pub fn library_tabs(&self) -> impl Iterator<Item = TabId> + '_ {
        self.tabs
            .iter()
            .filter(|(_, tab)| tab.library)
            .map(|(id, _)| *id)
    }
    fn library_in(&self, frame: WindowId) -> Option<TabId> {
        self.frames
            .get(&frame)?
            .tabs
            .iter()
            .copied()
            .find(|id| self.is_library(*id))
    }
    /// Shows the window's papers at `view`, in the tab that has them or a new one. Asked for
    /// with no window open, as from the menu bar, it opens in a window of its own.
    pub fn open_library(&mut self, from: Option<TabId>, view: &str) {
        let frame = from.and_then(|id| self.tabs.get(&id)).map(|tab| tab.frame);
        if let Some(id) = frame.and_then(|frame| self.library_in(frame)) {
            self.select_tab(id);
            // A tab still loading opens at the view it was first asked for.
            return self.shell(id, &format!("openLibrary({})", script_string(view)));
        }
        let asked = self
            .pending
            .iter()
            .any(|(_, initial)| matches!(initial, Initial::Library(_)));
        if !asked {
            let placement = match frame {
                Some(_) => Placement::Tab,
                None => Placement::Window,
            };
            self.pending
                .push((placement, Initial::Library(view.to_owned())));
        }
    }
    /// The tab's page is ready: it draws the papers and reports once it has.
    pub fn begin_library(&mut self, id: TabId, view: &str) {
        let Some(frame) = self.tabs.get(&id).map(|tab| tab.frame) else {
            return;
        };
        self.push_tabs(frame);
        self.fit_menus();
        self.tell_library_what_is_written();
        self.shell(id, &format!("openLibrary({})", script_string(view)));
    }
    /// A highlight dragged or copied from the papers is a quotation written for the
    /// document last worked on, so the page knows whether that is LaTeX or Markdown.
    pub fn tell_library_what_is_written(&self) {
        let latex = self
            .latex_recent
            .and_then(|id| self.tabs.get(&id))
            .is_some_and(|tab| tab.document.latex);
        let citing = if latex { "latex" } else { "markdown" };
        for library in self.library_tabs() {
            self.shell_update(library, json!({ "citing": citing }));
        }
    }
    pub fn library_shown(&mut self, id: TabId) {
        // The page reports each time it is asked for a view; the tab opens once.
        if !self
            .tabs
            .get(&id)
            .is_some_and(|tab| tab.library && tab.opening)
        {
            return;
        }
        self.first_document_attached(id);
        self.focus_editor(id);
        self.first_document_shown(id);
        if self.options.verifying {
            self.eval(id, include_str!("../verify/library.js"));
        }
    }
    /// Menu commands in the Papers tab: there is no document to act on, so only those that
    /// open, close, find, show or set something do anything. True when nothing is left to do.
    pub fn library_menu(&self, id: TabId, menu: &str) -> bool {
        self.is_library(id)
            && !matches!(
                menu,
                "close"
                    | "open-folder"
                    | "quick-open"
                    | "command-palette"
                    | "settings"
                    | "show-files"
                    | "toggle-sidebar"
                    | "find-in-folder"
                    | "find"
                    | "editor:undo"
                    | "editor:redo"
                    | "word-count"
                    | "compact"
                    | "paste-plain"
            )
    }
}
