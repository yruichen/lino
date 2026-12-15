//! Saving: choosing a target for a new document, asking about a file changed elsewhere,
//! and the Save and Save As commands.
use super::{ask, Choice};
use crate::host::{Host, TabId};
use lino_protocol::SaveTarget;
use serde_json::Value;
use std::path::PathBuf;

impl Host {
    /// Asks where to save a document that has no file yet. The dialog starts in the
    /// window's open folder, where the document most likely belongs.
    fn choose_target(&mut self, id: TabId) -> Result<Option<SaveTarget>, String> {
        let root = self
            .root(id)
            .map(PathBuf::from)
            .filter(|root| root.is_dir());
        let Some(doc) = self.tabs.get(&id) else {
            return Ok(None);
        };
        // The name the tab shows, such as "Untitled 2", in the interface language.
        let name = format!("{}.md", self.tab_label(doc).trim_end_matches(".md"));
        let dialog = rfd::FileDialog::new()
            .add_filter("Markdown", &["md", "markdown"])
            .set_file_name(name)
            .set_parent(doc.window.as_ref());
        let dialog = match root {
            Some(root) => dialog.set_directory(root),
            None => dialog,
        };
        let Some(path) = dialog.save_file() else {
            return Ok(None);
        };
        self.runtime
            .save_target(&path)
            .map(Some)
            .map_err(|error| error.message)
    }
    /// Saves, asking for a location when needed. A file another app changed since it was
    /// read is only overwritten after asking; the observed version guards the write.
    pub fn save(
        &mut self,
        id: TabId,
        as_new: bool,
        then: impl FnOnce(&mut Host, TabId, Result<bool, String>) + 'static,
    ) {
        let Some(doc) = self.tabs.get(&id) else {
            return;
        };
        let mut choose = as_new || !doc.document.has_file;
        let mut target: Option<SaveTarget> = None;
        if !choose {
            let (session, file) = (doc.document.session.clone(), doc.document.file_ref.clone());
            let label = doc
                .document
                .label
                .clone()
                .unwrap_or_else(|| "Untitled".into());
            if let (Some(session), Some(file)) = (session, file) {
                let change = self
                    .runtime
                    .external_change(&session, &file)
                    .unwrap_or_default();
                if change != "unchanged" && !change.is_empty() {
                    let path = self.runtime.document_path(&session).ok().flatten();
                    let observed = path.and_then(|path| {
                        self.runtime.save_target(std::path::Path::new(&path)).ok()
                    });
                    let (overwrite, copy, cancel) = (
                        self.text("dialog.overwriteFile", "Overwrite File", &[]),
                        self.text("menu.saveAs", "Save As…", &[]),
                        self.text("button.cancel", "Cancel", &[]),
                    );
                    match ask(
                        self.tabs.get(&id).map(|doc| doc.window.as_ref()),
                        format!(
                            "{}\n\n{}",
                            self.text(
                                "dialog.conflictTitle",
                                "“%@” changed outside Lino.",
                                &[&label]
                            ),
                            self.text(
                                "dialog.conflictDetail",
                                "Your local edits are preserved.",
                                &[]
                            )
                        ),
                        [&overwrite, &copy, &cancel],
                    ) {
                        Choice::Save => target = observed,
                        Choice::Discard => {
                            if let Some(observed) = observed {
                                let _ = self.runtime.release_save_target(observed);
                            }
                            choose = true;
                        }
                        Choice::Cancel => {
                            if let Some(observed) = observed {
                                let _ = self.runtime.release_save_target(observed);
                            }
                            return then(self, id, Ok(false));
                        }
                    }
                }
            }
        }
        if choose {
            match self.choose_target(id) {
                Ok(Some(value)) => target = Some(value),
                Ok(None) => return then(self, id, Ok(false)),
                Err(error) => return then(self, id, Err(error)),
            }
        }
        let argument = target
            .as_ref()
            .and_then(|value| serde_json::to_string(value).ok())
            .map(Value::String)
            .unwrap_or(Value::Null);
        self.call(
            id,
            "saveDocument",
            vec![argument],
            move |host, id, result| {
                if let Some(target) = target {
                    let _ = host.runtime.release_save_target(target);
                }
                if result.is_ok() {
                    host.check_external(id);
                    host.lists_changed(id);
                }
                then(host, id, result.map(|_| true));
            },
        );
    }
    pub fn save_command(&mut self, id: TabId, as_new: bool) {
        if !self.begin(id) {
            return;
        }
        self.save(id, as_new, |host, id, result| {
            host.end(id);
            match result {
                // Saving a LaTeX document refreshes its PDF, unless the user compiles with ⌘B only.
                Ok(_) if host.preferences.values.latex_compile_on_save => host.compile(id),
                Ok(_) => {}
                Err(error) => host.report(id, &error),
            }
        });
    }
}
