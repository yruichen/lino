//! Closing tabs and quitting: each tab asks about unsaved changes in turn, and cancelling
//! any one keeps the rest open.
use crate::host::{Host, TabId};
use serde_json::json;

impl Host {
    /// Closes a tab after asking about unsaved changes; the tab is shown while asking.
    pub fn close_tab(&mut self, id: TabId) {
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        // Its document is opened but not yet in the page: closing now would leave the
        // document's session open behind it, so the tab closes once the document is in place.
        if doc.opening
            && doc.editor_ready
            && doc.initial.is_none()
            && doc.reading.is_none()
            && doc.picture.is_none()
        {
            doc.close_when_open = true;
            return;
        }
        // A tab without a document has nothing to save: a page still loading, a document
        // that could not open, or a reading tab without its note (its state is kept as the
        // reader goes). With the note beside, a reading tab closes as a document does.
        if !doc.editor_ready || doc.document.session.is_none() {
            return self.remove_tab(id);
        }
        // A document closed while it was opening is only shown if there is something to ask.
        let show = !std::mem::take(&mut doc.close_when_open) || doc.document.dirty;
        // A tab in the middle of a save or export stays, and so does its window.
        if !self.begin(id) {
            return self.cancel_quit();
        }
        if show {
            self.select_tab(id);
        }
        self.replacement_intent(id, true, |host, id, intent| match intent {
            Ok(Some(intent)) => host.call(
                id,
                "closeDocument",
                vec![json!(intent)],
                |host, id, result| match result {
                    Ok(_) => host.remove_tab(id),
                    Err(error) => {
                        host.report(id, &error);
                        host.cancel_quit();
                        host.finish_replacement(id);
                    }
                },
            ),
            Ok(None) => {
                host.cancel_quit();
                host.finish_replacement(id);
            }
            Err(error) => {
                host.report(id, &error);
                host.cancel_quit();
                host.finish_replacement(id);
            }
        });
    }
    /// Quit closes each tab in turn; cancelling any one keeps the app running.
    pub fn quit_all(&mut self) {
        if self.quitting {
            return;
        }
        self.remember_open_files();
        self.quitting = true;
        self.quit_next();
    }
    pub fn quit_next(&mut self) {
        match self.frames.values().next().map(|frame| frame.active) {
            Some(id) => self.close_tab(id),
            None => self.exit = true,
        }
    }
    /// A cancelled close stops quitting and closing windows alike.
    fn cancel_quit(&mut self) {
        self.quitting = false;
        self.closing.clear();
        // Restart to Update waits for the next quit.
        self.updates.restart = false;
    }
}
