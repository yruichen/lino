//! Document flows in a window, mirroring the macOS host's sequences: freeze input and
//! ask about unsaved changes, let the runtime open, save, reload or close, attach the
//! result, then resume. Files changed by other apps are watched and reported.
use crate::{
    host::{Host, Initial, Placement, TabId},
    UserEvent,
};
use lino_protocol::CloseIntent;
use serde_json::{json, Value};
use std::path::PathBuf;

mod closing;
mod drafts;
mod external;
mod launch;
mod saving;

enum Choice {
    Save,
    Discard,
    Cancel,
}

fn ask(window: Option<&tao::window::Window>, description: String, buttons: [&String; 3]) -> Choice {
    let dialog = rfd::MessageDialog::new()
        .set_title("Lino")
        .set_description(description)
        .set_buttons(rfd::MessageButtons::YesNoCancelCustom(
            buttons[0].clone(),
            buttons[1].clone(),
            buttons[2].clone(),
        ));
    let dialog = match window {
        Some(window) => dialog.set_parent(window),
        None => dialog,
    };
    match dialog.show() {
        rfd::MessageDialogResult::Yes => Choice::Save,
        rfd::MessageDialogResult::No => Choice::Discard,
        rfd::MessageDialogResult::Custom(label) if &label == buttons[0] => Choice::Save,
        rfd::MessageDialogResult::Custom(label) if &label == buttons[1] => Choice::Discard,
        _ => Choice::Cancel,
    }
}

impl Host {
    /// The editor page is ready: apply preferences, then open the tab's document. A spare
    /// page has none yet and waits for a tab to take it.
    pub fn editor_ready(&mut self, id: TabId) {
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        doc.editor_ready = true;
        self.mark("editor-ready");
        let preferences = serde_json::to_string(&self.preferences).unwrap_or_default();
        self.call(
            id,
            "applyPreferences",
            vec![json!(preferences)],
            move |host, id, result| {
                if let Err(error) = result {
                    host.report(id, &error);
                }
                host.open_initial(id);
            },
        );
    }
    /// Opens the document the tab was created for, once.
    pub fn open_initial(&mut self, id: TabId) {
        let Some(initial) = self.tabs.get_mut(&id).and_then(|doc| doc.initial.take()) else {
            return;
        };
        if let Initial::Open(path) = &initial {
            if lino_runtime::reading::readable(path) {
                return self.begin_reading(id, path.clone());
            }
            if lino_runtime::pictures::viewable(path) {
                return self.show_picture(id, path.clone());
            }
        }
        if let Initial::Library(view) = &initial {
            return self.begin_library(id, view);
        }
        if let (Initial::Welcome, Some(tab)) = (&initial, self.tabs.get_mut(&id)) {
            tab.welcome = true;
        }
        let (opened, path) = match initial {
            Initial::Open(path) => (self.runtime.open_file(&path, None), Some(path)),
            Initial::Restore(key) => (self.runtime.restore_recovery(&key, None), None),
            Initial::New | Initial::Welcome | Initial::Library(_) => {
                (self.runtime.new_document(None), None)
            }
        };
        let opened = opened
            .map_err(|error| error.message)
            .and_then(|opened| serde_json::to_string(&opened).map_err(|error| error.to_string()));
        if opened.is_err() && path.is_some() {
            // A file that cannot be opened still leaves a usable tab.
            if let Err(error) = &opened {
                self.report(id, error);
            }
            let number = self.next_untitled();
            if let Some(tab) = self.tabs.get_mut(&id) {
                tab.coming = None;
                tab.untitled = number;
            }
            let fallback = self
                .runtime
                .new_document(None)
                .map_err(|error| error.message)
                .and_then(|opened| {
                    serde_json::to_string(&opened).map_err(|error| error.to_string())
                });
            return self.attach(id, fallback, None, false);
        }
        self.attach(id, opened, path, false);
    }
    /// A new tab's document is in place: show the tab if it is still the chosen one, then
    /// load the window's next spare page once the shown one has settled. Of new tabs asked
    /// for in quick succession only the last comes into view, so the window does not flash
    /// through the others as each one's document arrives.
    pub fn first_document_attached(&mut self, id: TabId) {
        let Some(tab) = self.tabs.get_mut(&id) else {
            return;
        };
        let frame = tab.frame;
        tab.opening = false;
        let close = tab.close_when_open;
        let welcome = std::mem::take(&mut tab.welcome);
        let reveal = std::mem::take(&mut tab.reveal);
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(600));
            let _ = proxy.send_event(UserEvent::Spare(frame));
        });
        if close {
            return self.close_tab(id);
        }
        if reveal {
            self.bring_into_view(id);
        }
        if welcome {
            self.show_welcome(id);
        }
        self.reveal_when_drawn(id);
    }
    pub fn document_changed(&mut self, id: TabId, message: &Value) {
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        // A reading tab keeps its PDF's name; the note beside it only marks it unsaved.
        let label = if doc.reading.is_some() {
            doc.document.label.clone()
        } else {
            message["label"].as_str().map(str::to_owned)
        };
        let next = crate::host::DocumentState {
            has_file: message["hasFile"] == json!(true),
            dirty: message["dirty"] == json!(true),
            saving: message["saving"] == json!(true),
            latex: message["documentKind"] == json!("latex"),
            bibliography: message["documentKind"] == json!("bibliography"),
            text: message["documentKind"] == json!("text"),
            label,
            session: message["sessionId"].as_str().map(str::to_owned),
            file_ref: message["fileRef"].as_str().map(str::to_owned),
        };
        // The editor reports after each burst of typing; redraw the strip and the sidebar's
        // current file only when what they show changes.
        let strip_changed = next.label != doc.document.label || next.dirty != doc.document.dirty;
        let moved = next.session != doc.document.session || next.file_ref != doc.document.file_ref;
        // The file watcher reports other apps' changes; here only a new file or a finished
        // save needs a fresh look, not every burst of typing.
        let saved = doc.document.saving && !next.saving;
        let recheck = (moved || saved) && !next.saving;
        let kind_changed = next.latex != doc.document.latex
            || next.bibliography != doc.document.bibliography
            || next.text != doc.document.text;
        if next.label.is_some() {
            doc.coming = None;
        }
        doc.document = next;
        let frame = doc.frame;
        if strip_changed {
            self.push_tabs(frame);
        }
        if kind_changed && self.active == Some(id) {
            self.fit_menus();
        }
        self.watch_file(id);
        if recheck {
            self.check_external(id);
        }
        if moved {
            self.shell_update(id, json!({ "current": self.current_entry(id) }));
        }
        // Another file, a save, or a change of kind may change which main file the
        // document compiles with, and what its project holds.
        if moved || saved || kind_changed {
            self.read_project(id);
        }
    }

    // MARK: Replacing

    /// Freezes input, then asks about unsaved changes. `Ok(None)` means the user cancelled.
    pub fn replacement_intent(
        &mut self,
        id: TabId,
        closing: bool,
        then: impl FnOnce(&mut Host, TabId, Result<Option<String>, String>) + 'static,
    ) {
        self.call(id, "prepareReplacement", vec![], move |host, id, result| {
            let value = match result {
                Ok(value) => value,
                Err(error) => return then(host, id, Err(error)),
            };
            let Some(original) = value["intentJson"].as_str().map(str::to_owned) else {
                return then(
                    host,
                    id,
                    Err("The editor did not describe the document.".into()),
                );
            };
            if value["dirty"] != json!(true) {
                return then(host, id, Ok(Some(original)));
            }
            let label = match value["label"].as_str() {
                Some(label) => label.to_owned(),
                None => host
                    .tabs
                    .get(&id)
                    .map(|tab| host.tab_label(tab))
                    .unwrap_or_default(),
            };
            let title = if closing {
                host.text(
                    "dialog.closeUnsavedTitle",
                    "Save changes to “%@” before closing?",
                    &[&label],
                )
            } else {
                host.text("dialog.unsavedTitle", "Save changes to “%@”?", &[&label])
            };
            let detail = host.text(
                "dialog.unsavedDetail",
                "Changes will be lost if you do not save them.",
                &[],
            );
            let (save, discard, cancel) = (
                host.text("button.save", "Save", &[]),
                host.text("dialog.discardChanges", "Do Not Save", &[]),
                host.text("button.cancel", "Cancel", &[]),
            );
            let choice = ask(
                host.tabs.get(&id).map(|doc| doc.window.as_ref()),
                format!("{title}\n\n{detail}"),
                [&save, &discard, &cancel],
            );
            let as_intent = |result: Result<Value, String>| {
                result.map(|value| value.as_str().map(str::to_owned))
            };
            match choice {
                Choice::Save => host.save(id, false, move |host, id, saved| match saved {
                    Ok(true) => host.call(
                        id,
                        "replacementIntent",
                        vec![json!(false)],
                        move |host, id, r| then(host, id, as_intent(r)),
                    ),
                    Ok(false) => then(host, id, Ok(None)),
                    Err(error) => then(host, id, Err(error)),
                }),
                Choice::Discard => host.call(
                    id,
                    "replacementIntent",
                    vec![json!(true)],
                    move |host, id, r| then(host, id, as_intent(r)),
                ),
                Choice::Cancel => then(host, id, Ok(None)),
            }
        });
    }
    /// Marks the tab busy for one flow; false when it is not ready or already busy.
    pub(crate) fn begin(&mut self, id: TabId) -> bool {
        match self.tabs.get_mut(&id) {
            Some(doc) if doc.editor_ready && !doc.busy => {
                doc.busy = true;
                true
            }
            _ => false,
        }
    }
    pub(crate) fn end(&mut self, id: TabId) {
        if let Some(doc) = self.tabs.get_mut(&id) {
            doc.busy = false;
        }
    }
    /// Opens `path` in this tab when it holds an untouched new document; otherwise in a new
    /// tab beside it.
    pub fn open_if_empty(&mut self, id: TabId, path: PathBuf) {
        if self.is_library(id) {
            return self.pending.push((Placement::Tab, Initial::Open(path)));
        }
        // A document with a file or unsaved changes is never replaced; open beside it
        // without freezing its editor for the question.
        let kept = self
            .tabs
            .get(&id)
            .is_some_and(|doc| doc.document.has_file || doc.document.dirty);
        if kept {
            return self.open_beside(id, path);
        }
        if !self.begin(id) {
            return self.pending.push((Placement::Tab, Initial::Open(path)));
        }
        self.call(id, "prepareReplacement", vec![], move |host, id, result| {
            let reusable = result.as_ref().ok().filter(|value| {
                value["dirty"] == json!(false)
                    && value["hasFile"] == json!(false)
                    && value["replaceableEmpty"] == json!(true)
            });
            let Some(intent) =
                reusable.and_then(|value| value["intentJson"].as_str().map(str::to_owned))
            else {
                host.finish_replacement(id);
                return host.open_beside(id, path);
            };
            host.replace_with(id, intent, Some(path));
        });
    }
    /// Opens `path` in a new tab after this one.
    fn open_beside(&mut self, id: TabId, path: PathBuf) {
        let added = match self.tabs.get(&id).map(|tab| tab.frame) {
            Some(frame) => self.add_tab(frame, Initial::Open(path), false),
            None => Err("The window has closed.".into()),
        };
        if let Err(error) = added {
            self.report(id, &error);
        }
    }
    /// Replaces the tab's document with `path`, or a new one, on a worker thread.
    fn replace_with(&mut self, id: TabId, intent: String, path: Option<PathBuf>) {
        let runtime = self.runtime.clone();
        let proxy = self.proxy.clone();
        // Reading a file can take a while; the window keeps drawing meanwhile.
        std::thread::spawn(move || {
            let opened = serde_json::from_str::<CloseIntent>(&intent)
                .map_err(|error| error.to_string())
                .and_then(|close| {
                    match &path {
                        Some(path) => runtime.open_file(path, Some(close)),
                        None => runtime.new_document(Some(close)),
                    }
                    .map_err(|error| error.message)
                })
                .and_then(|opened| {
                    serde_json::to_string(&opened).map_err(|error| error.to_string())
                });
            let _ = proxy.send_event(UserEvent::Opened(id, opened, path));
        });
    }
    /// Reloads the file from disk, asking first when there are unsaved changes.
    pub fn reload(&mut self, id: TabId) {
        let Some(file) = self
            .tabs
            .get(&id)
            .and_then(|doc| doc.document.file_ref.clone())
        else {
            return;
        };
        if !self.begin(id) {
            return;
        }
        self.replacement_intent(id, false, move |host, id, intent| match intent {
            Ok(Some(intent)) => {
                let opened = serde_json::from_str::<CloseIntent>(&intent)
                    .map_err(|error| error.to_string())
                    .and_then(|close| {
                        host.runtime
                            .reload_document(close, &file)
                            .map_err(|error| error.message)
                    })
                    .and_then(|opened| {
                        serde_json::to_string(&opened).map_err(|error| error.to_string())
                    });
                host.attach(id, opened, None, true);
            }
            Ok(None) => host.finish_replacement(id),
            Err(error) => {
                host.report(id, &error);
                host.finish_replacement(id);
            }
        });
    }
    /// The file an opened document reads, by which the page keeps the view each file was
    /// last shown in. Null for a document with no file.
    pub fn view_key(&self, opened: &str) -> serde_json::Value {
        serde_json::from_str::<serde_json::Value>(opened)
            .ok()
            .and_then(|opened| {
                let session = opened["status"]["session_id"].as_str()?.to_string();
                self.runtime.document_path(&session).ok()?
            })
            .map_or(serde_json::Value::Null, serde_json::Value::String)
    }

    pub fn attach(
        &mut self,
        id: TabId,
        opened: Result<String, String>,
        path: Option<PathBuf>,
        replacing: bool,
    ) {
        match opened {
            Ok(json) => {
                if let Some(path) = &path {
                    let _ = self.runtime.note_navigation_file(path);
                    self.refresh_recent();
                }
                // The line this file was opened to show, from the PDF or the project.
                let canonical = path.as_ref().and_then(|path| path.canonicalize().ok());
                let arrival = self
                    .arrival
                    .take_if(|(wanted, _)| Some(&*wanted) == canonical.as_ref())
                    .map(|(_, line)| line);
                let review = canonical.is_some()
                    && self
                        .review_arrival
                        .take_if(|wanted| Some(&*wanted) == canonical.as_ref())
                        .is_some();
                let key = self.view_key(&json);
                self.call(
                    id,
                    "attachDocument",
                    vec![json!(json), key],
                    move |host, id, result| {
                        if let Err(error) = result {
                            host.report(id, &error);
                        }
                        if let Some(line) = arrival {
                            host.call(id, "navigateLine", vec![json!(line)], |_, _, _| {});
                        }
                        if replacing {
                            host.finish_replacement(id);
                        } else {
                            host.mark("editable");
                            host.first_document_attached(id);
                            host.focus_editor(id);
                            host.first_document_shown(id);
                        }
                        // Last, so the review keeps the keyboard the editor was just given.
                        if review {
                            host.call(
                                id,
                                "command",
                                vec![json!("review-flashcards")],
                                |_, _, _| {},
                            );
                        }
                    },
                );
            }
            Err(error) => {
                self.report(id, &error);
                if replacing {
                    self.finish_replacement(id);
                } else {
                    self.first_document_attached(id);
                }
            }
        }
    }
    pub fn finish_replacement(&mut self, id: TabId) {
        self.call(id, "cancelReplacement", vec![], |host, id, _| {
            host.end(id);
            host.focus_editor(id);
        });
    }
    /// Gives the keyboard to the tab's editor; a tab behind the shown one keeps its turn.
    pub fn focus_editor(&mut self, id: TabId) {
        let Some(doc) = self.tabs.get(&id) else {
            return;
        };
        if self
            .frames
            .get(&doc.frame)
            .is_none_or(|entry| entry.active != id)
        {
            return;
        }
        let _ = doc.page.focus();
        // A reading tab's keyboard scrolls its PDF.
        if doc.reading.is_some() {
            return self.shell(id, "focusReader()");
        }
        if doc.library {
            return self.shell(id, "focusLibrary()");
        }
        if doc.picture.is_some() {
            return self.shell(id, "focusPicture()");
        }
        self.call(id, "focusEditor", vec![], |_, _, _| {});
    }
}
