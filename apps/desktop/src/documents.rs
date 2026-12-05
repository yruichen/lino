//! Document flows in a window, mirroring the macOS host's sequences: freeze input and
//! ask about unsaved changes, let the runtime open, save, reload or close, attach the
//! result, then resume. Files changed by other apps are watched and reported.
use crate::{
    host::{script_string, Host, Initial, Placement, TabId},
    UserEvent,
};
use lino_protocol::{CloseIntent, SaveTarget};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

/// The data folder's note of the files open at the last quit.
const OPEN_FILES: &str = "open-files.json";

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
        }
        if let (Initial::Welcome, Some(tab)) = (&initial, self.tabs.get_mut(&id)) {
            tab.welcome = true;
        }
        // Taken now, so the number stays with this document while others open and close.
        let number = self.next_untitled();
        if let Some(tab) = self.tabs.get_mut(&id) {
            tab.untitled = number;
        }
        let (opened, path) = match initial {
            Initial::Open(path) => (self.runtime.open_file(&path, None), Some(path)),
            Initial::Restore(key) => (self.runtime.restore_recovery(&key, None), None),
            Initial::New | Initial::Welcome => (self.runtime.new_document(None), None),
        };
        let opened = opened
            .map_err(|error| error.message)
            .and_then(|opened| serde_json::to_string(&opened).map_err(|error| error.to_string()));
        if opened.is_err() && path.is_some() {
            // A file that cannot be opened still leaves a usable tab.
            if let Err(error) = &opened {
                self.report(id, error);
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
        let kind_changed =
            next.latex != doc.document.latex || next.bibliography != doc.document.bibliography;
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

    // MARK: Changes from other apps

    /// Watches the document's file; a change triggers a check of what changed.
    fn watch_file(&mut self, id: TabId) {
        let runtime = self.runtime.clone();
        let proxy = Mutex::new(self.proxy.clone());
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        let binding = doc
            .document
            .session
            .clone()
            .zip(doc.document.file_ref.clone());
        let current = doc
            .watch
            .as_ref()
            .map(|(session, file, _)| (session.clone(), file.clone()));
        if binding == current {
            return;
        }
        doc.watch = None;
        doc.external = "unchanged".into();
        if let Some((session, file)) = binding {
            let watch = runtime.watch_document(
                &session,
                &file,
                Arc::new(move || {
                    if let Ok(proxy) = proxy.lock() {
                        let _ = proxy.send_event(UserEvent::FileChanged(id));
                    }
                }),
            );
            if let Ok(watch) = watch {
                doc.watch = Some((session, file, watch));
            }
        }
    }
    pub fn check_external(&self, id: TabId) {
        let Some((session, file)) = self
            .tabs
            .get(&id)
            .and_then(|doc| doc.watch.as_ref())
            .map(|(session, file, _)| (session.clone(), file.clone()))
        else {
            return;
        };
        let runtime = self.runtime.clone();
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            if let Ok(state) = runtime.external_change(&session, &file) {
                let _ = proxy.send_event(UserEvent::ExternalState(id, state));
            }
        });
    }
    pub fn external_state(&mut self, id: TabId, state: String) {
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        if doc.external == state {
            return;
        }
        doc.external = state.clone();
        self.shell_update(id, json!({ "external": state }));
    }

    // MARK: Replacing, saving and closing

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
                self.call(
                    id,
                    "attachDocument",
                    vec![json!(json)],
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
        self.call(id, "focusEditor", vec![], |_, _, _| {});
    }
    /// Closes a tab after asking about unsaved changes; the tab is shown while asking.
    pub fn close_tab(&mut self, id: TabId) {
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        // Its document is opened but not yet in the page: closing now would leave the
        // document's session open behind it, so the tab closes once the document is in place.
        if doc.opening && doc.editor_ready && doc.initial.is_none() && doc.reading.is_none() {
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
    /// With "reopen documents" on, notes the saved files open in each window, in tab order,
    /// so the next launch without files opens them again. The focused window goes last so
    /// it reopens in front. Unsaved documents are left to draft recovery.
    pub fn remember_open_files(&self) {
        if !self.preferences.values.reopen_documents {
            return;
        }
        let focused = self
            .active
            .and_then(|id| self.tabs.get(&id))
            .map(|tab| tab.frame);
        let mut frames: Vec<_> = self.frames.iter().collect();
        frames.sort_by_key(|(id, _)| Some(**id) == focused);
        let windows: Vec<Vec<String>> = frames
            .into_iter()
            .map(|(_, frame)| {
                frame
                    .tabs
                    .iter()
                    .filter_map(|id| self.tabs.get(id))
                    .filter_map(|tab| match (&tab.reading, &tab.document.session) {
                        (Some(pdf), _) => Some(pdf.to_string_lossy().into_owned()),
                        (None, Some(session)) => self.runtime.document_path(session).ok().flatten(),
                        (None, None) => None,
                    })
                    .collect::<Vec<_>>()
            })
            .filter(|files| !files.is_empty())
            .collect();
        let bytes = serde_json::to_vec_pretty(&json!({ "windows": windows })).unwrap_or_default();
        if let Err(error) = std::fs::write(self.data.join(OPEN_FILES), bytes) {
            eprintln!("open files: {error}");
        }
    }
    /// The windows of files noted at the last quit, keeping only files that still exist,
    /// when reopening is on.
    fn last_open_windows(&self) -> Vec<Vec<PathBuf>> {
        if !self.preferences.values.reopen_documents {
            return vec![];
        }
        let Ok(bytes) = std::fs::read(self.data.join(OPEN_FILES)) else {
            return vec![];
        };
        let saved: Value = serde_json::from_slice(&bytes).unwrap_or_default();
        saved["windows"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|window| {
                window
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(PathBuf::from)
                    .filter(|path| path.is_file())
                    .collect::<Vec<_>>()
            })
            .filter(|files| !files.is_empty())
            .collect()
    }

    // MARK: Launch

    /// Lino has finished launching, so every file that asked to open has arrived: files
    /// from the command line or Finder open first. Without them, the windows open at the
    /// last quit come back when that is on, and a new document otherwise. Drafts kept
    /// from a session that did not end normally are offered either way.
    pub fn launch(&mut self, files: Vec<PathBuf>) {
        self.launched = true;
        let automated = self.options.verifying || self.options.snapshot.is_some();
        let requested = !files.is_empty() || !self.pending.is_empty();
        for file in files {
            self.open_at_launch(file);
        }
        if !automated {
            if !requested {
                for window in self.last_open_windows() {
                    for (index, file) in window.into_iter().enumerate() {
                        let placement = if index == 0 {
                            Placement::Window
                        } else {
                            Placement::Background
                        };
                        self.pending.push((placement, Initial::Open(file)));
                    }
                }
            }
            // Restored drafts join the window in front, after its files.
            self.offer_drafts();
        }
        // With nothing to open, the window starts on the welcome page.
        if self.pending.is_empty() {
            self.pending.push((Placement::Tab, Initial::Welcome));
        }
    }
    /// A file to open while launching: the first opens in front and later ones keep their
    /// order behind it; a file asked for twice opens once.
    pub fn open_at_launch(&mut self, path: PathBuf) {
        let key = path.canonicalize().unwrap_or_else(|_| path.clone());
        let seen = self.pending.iter().any(|(_, initial)| match initial {
            Initial::Open(other) => other.canonicalize().unwrap_or_else(|_| other.clone()) == key,
            _ => false,
        });
        if seen {
            return;
        }
        let placement = if self.pending.is_empty() {
            Placement::Tab
        } else {
            Placement::Background
        };
        self.pending.push((placement, Initial::Open(path)));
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
    }

    // MARK: Drafts

    pub(crate) fn drafts(&self) -> Vec<Value> {
        match self.runtime.list_recoveries() {
            Ok(entries) => serde_json::to_value(entries)
                .ok()
                .and_then(|value| value.as_array().cloned())
                .unwrap_or_default(),
            Err(error) => {
                eprintln!("recovery: {}", error.message);
                vec![]
            }
        }
    }
    /// At launch, one question covers every kept draft: restore them all, go through them
    /// one by one, or leave them for File ▸ Recover Unsaved Documents. A single draft is
    /// asked about directly. Restored copies go behind the documents opening in front.
    fn offer_drafts(&mut self) {
        let entries = self.drafts();
        if entries.len() < 2 {
            return self.review_drafts(entries);
        }
        let names = entries
            .iter()
            .map(|entry| format!("“{}”", entry["label"].as_str().unwrap_or("Untitled")))
            .collect::<Vec<_>>()
            .join(", ");
        let (all, review, later) = (
            self.text("recovery.restoreAll", "Restore All", &[]),
            self.text("recovery.review", "Choose…", &[]),
            self.text("recovery.later", "Later", &[]),
        );
        let description = format!(
            "{}\n\n{names}\n\n{}",
            self.text("recovery.title", "Recover Unsaved Documents", &[]),
            self.text(
                "recovery.detail",
                "Recovery opens an unsaved copy without overwriting the original file.",
                &[]
            )
        );
        match ask(None, description, [&all, &review, &later]) {
            Choice::Save => {
                // An unreadable draft is kept for a later look instead of failing in a tab.
                for entry in entries.iter().filter(|entry| entry["problem"].is_null()) {
                    if let Some(key) = entry["key"].as_str() {
                        self.restore_draft(key.to_owned());
                    }
                }
            }
            Choice::Discard => self.review_drafts(entries),
            Choice::Cancel => {}
        }
    }
    fn restore_draft(&mut self, key: String) {
        let placement = if self.pending.is_empty() {
            Placement::Tab
        } else {
            Placement::Background
        };
        self.pending.push((placement, Initial::Restore(key)));
    }
    /// File ▸ Recover Unsaved Documents: each kept draft in turn, or a note that there is none.
    pub fn restore_drafts(&mut self) {
        let entries = self.drafts();
        if entries.is_empty() {
            rfd::MessageDialog::new()
                .set_title("Lino")
                .set_description(self.text("recovery.emptyTitle", "No Documents to Recover", &[]))
                .show();
            return;
        }
        self.review_drafts(entries);
    }
    /// Offers each draft: restore it in a new tab, discard it, or leave this and the rest
    /// for later.
    fn review_drafts(&mut self, entries: Vec<Value>) {
        for entry in entries {
            let Some(key) = entry["key"].as_str().map(str::to_owned) else {
                continue;
            };
            let label = entry["label"].as_str().unwrap_or("Untitled");
            let problem = entry["problem"]
                .as_str()
                .map(|problem| format!("\n\n{problem}"))
                .unwrap_or_default();
            let (restore, discard, later) = (
                self.text("recovery.restore", "Restore Copy", &[]),
                self.text("recovery.discardCopy", "Discard Copy", &[]),
                self.text("recovery.later", "Later", &[]),
            );
            match ask(
                None,
                format!(
                    "{}: “{label}”\n\n{}{problem}",
                    self.text("recovery.title", "Recover Unsaved Documents", &[]),
                    self.text(
                        "recovery.detail",
                        "Recovery opens an unsaved copy without overwriting the original file.",
                        &[]
                    )
                ),
                [&restore, &discard, &later],
            ) {
                Choice::Save => self.restore_draft(key),
                Choice::Discard => {
                    if let Err(error) = self.runtime.discard_recovery(&key) {
                        eprintln!("recovery: {}", error.message);
                    }
                }
                Choice::Cancel => break,
            }
        }
    }

    // MARK: Verification

    /// After the first document appears: `--show`, `--snapshot` and `--verify`.
    pub fn first_document_shown(&mut self, id: TabId) {
        // Several commands may be given, separated by commas, such as `toggle-sidebar,add-by-doi`.
        if let Some(commands) = self.options.show.take() {
            for command in commands.split(',').map(str::trim).filter(|c| !c.is_empty()) {
                self.shell(id, &format!("command({})", script_string(command)));
            }
        }
        if self.options.snapshot.is_some() {
            let proxy = self.proxy.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1500));
                let _ = proxy.send_event(UserEvent::Snapshot(id));
            });
        }
        if self.options.verify {
            self.options.verify = false;
            // The smoke test reads English labels, whatever the system language.
            if self.preferences.values.language != "en" {
                let mut values = self.preferences.values.clone();
                values.language = "en".into();
                self.set_preferences(id, values);
            }
            // A LaTeX launch file runs the compile and preview suite instead, a chapter
            // of a LaTeX project the project suite, and a bibliography the library suite.
            self.eval(
                id,
                if self.options.verify_project {
                    include_str!("../verify/latex-project.js")
                } else if self.options.verify_bibliography {
                    include_str!("../verify/bibliography.js")
                } else if self.options.verify_reading {
                    include_str!("../verify/reading.js")
                } else if self.options.verify_latex {
                    include_str!("../verify/latex.js")
                } else {
                    include_str!("../verify/markdown.js")
                },
            );
        }
    }
    /// Waits for one round trip to the page, so anything drawn before it is in the capture.
    /// Captures what the window shows: its chosen tab, which other files opened at launch
    /// may have replaced since the first document appeared.
    pub fn take_snapshot(&self, id: TabId) {
        let id = self
            .tabs
            .get(&id)
            .and_then(|tab| self.frames.get(&tab.frame))
            .map_or(id, |entry| entry.shown);
        let Some(doc) = self.tabs.get(&id) else {
            return;
        };
        let proxy = Mutex::new(self.proxy.clone());
        let _ = doc
            .page
            .evaluate_script_with_callback("document.body.offsetHeight", move |_| {
                if let Ok(proxy) = proxy.lock() {
                    let _ = proxy.send_event(UserEvent::SnapshotReady(id));
                }
            });
    }
    pub fn capture_snapshot(&mut self, id: TabId) {
        let Some(path) = self.options.snapshot.take() else {
            return;
        };
        #[cfg(target_os = "macos")]
        if let Some(doc) = self.tabs.get(&id) {
            let proxy = self.proxy.clone();
            crate::snapshot::capture(&doc.page, path, move |result| {
                if let Err(error) = result {
                    eprintln!("snapshot: {error}");
                }
                let _ = proxy.send_event(UserEvent::SnapshotTaken);
            });
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = id;
            eprintln!(
                "snapshot: not available on this platform ({})",
                path.display()
            );
            self.exit = true;
        }
    }
}
