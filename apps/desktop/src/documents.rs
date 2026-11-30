//! Document flows in a window, mirroring the macOS host's sequences: freeze input and
//! ask about unsaved changes, let the runtime open, save, reload or close, attach the
//! result, then resume. Files changed by other apps are watched and reported.
use crate::{
    host::{script_string, Host, Initial},
    UserEvent,
};
use lino_protocol::{CloseIntent, SaveTarget};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tao::window::WindowId;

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
    /// The editor page is ready: apply preferences, then show the window's first document.
    pub fn editor_ready(&mut self, id: WindowId) {
        let Some(doc) = self.windows.get_mut(&id) else {
            return;
        };
        doc.editor_ready = true;
        let initial = doc.initial.take().unwrap_or(Initial::New);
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
                let (opened, path) = match initial {
                    Initial::Open(path) => (host.runtime.open_file(&path, None), Some(path)),
                    Initial::Restore(key) => (host.runtime.restore_recovery(&key, None), None),
                    Initial::New => (host.runtime.new_document(None), None),
                };
                let opened = opened.map_err(|error| error.message).and_then(|opened| {
                    serde_json::to_string(&opened).map_err(|error| error.to_string())
                });
                if opened.is_err() && path.is_some() {
                    // A file that cannot be opened still leaves a usable window.
                    if let Err(error) = &opened {
                        host.report(id, error);
                    }
                    let fallback = host
                        .runtime
                        .new_document(None)
                        .map_err(|error| error.message)
                        .and_then(|opened| {
                            serde_json::to_string(&opened).map_err(|error| error.to_string())
                        });
                    return host.attach(id, fallback, None, false);
                }
                host.attach(id, opened, path, false);
            },
        );
    }
    pub fn document_changed(&mut self, id: WindowId, message: &Value) {
        let Some(doc) = self.windows.get_mut(&id) else {
            return;
        };
        doc.document = crate::host::DocumentState {
            has_file: message["hasFile"] == json!(true),
            label: message["label"].as_str().map(str::to_owned),
            session: message["sessionId"].as_str().map(str::to_owned),
            file_ref: message["fileRef"].as_str().map(str::to_owned),
        };
        doc.window
            .set_title(doc.document.label.as_deref().unwrap_or("Untitled"));
        let saving = message["saving"] == json!(true);
        self.watch_file(id);
        if !saving {
            self.check_external(id);
        }
        self.shell_update(id, json!({ "current": self.current_entry(id) }));
    }

    // MARK: Changes from other apps

    /// Watches the document's file; a change triggers a check of what changed.
    fn watch_file(&mut self, id: WindowId) {
        let runtime = self.runtime.clone();
        let proxy = Mutex::new(self.proxy.clone());
        let Some(doc) = self.windows.get_mut(&id) else {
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
    pub fn check_external(&self, id: WindowId) {
        let Some((session, file)) = self
            .windows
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
    pub fn external_state(&mut self, id: WindowId, state: String) {
        let Some(doc) = self.windows.get_mut(&id) else {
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
        id: WindowId,
        closing: bool,
        then: impl FnOnce(&mut Host, WindowId, Result<Option<String>, String>) + 'static,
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
            let untitled = host.text("document.untitled", "Untitled", &[]);
            let label = value["label"].as_str().unwrap_or(&untitled).to_owned();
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
                host.windows.get(&id).map(|doc| &doc.window),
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
    fn choose_target(&mut self, id: WindowId) -> Result<Option<SaveTarget>, String> {
        let Some(doc) = self.windows.get(&id) else {
            return Ok(None);
        };
        let name = format!(
            "{}.md",
            doc.document
                .label
                .as_deref()
                .unwrap_or("Untitled")
                .trim_end_matches(".md")
        );
        let Some(path) = rfd::FileDialog::new()
            .add_filter("Markdown", &["md", "markdown"])
            .set_file_name(name)
            .set_parent(&doc.window)
            .save_file()
        else {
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
        id: WindowId,
        as_new: bool,
        then: impl FnOnce(&mut Host, WindowId, Result<bool, String>) + 'static,
    ) {
        let Some(doc) = self.windows.get(&id) else {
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
                        self.windows.get(&id).map(|doc| &doc.window),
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
    pub fn save_command(&mut self, id: WindowId, as_new: bool) {
        if !self.begin(id) {
            return;
        }
        self.save(id, as_new, |host, id, result| {
            host.end(id);
            if let Err(error) = result {
                host.report(id, &error);
            }
        });
    }
    /// Marks the window busy for one flow; false when it is not ready or already busy.
    pub(crate) fn begin(&mut self, id: WindowId) -> bool {
        match self.windows.get_mut(&id) {
            Some(doc) if doc.editor_ready && !doc.busy => {
                doc.busy = true;
                true
            }
            _ => false,
        }
    }
    pub(crate) fn end(&mut self, id: WindowId) {
        if let Some(doc) = self.windows.get_mut(&id) {
            doc.busy = false;
        }
    }
    /// Opens `path` here when this window holds an untouched new document; otherwise in a new window.
    pub fn open_if_empty(&mut self, id: WindowId, path: PathBuf) {
        if !self.begin(id) {
            return self.pending.push(Initial::Open(path));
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
                host.pending.push(Initial::Open(path));
                return host.finish_replacement(id);
            };
            host.replace_with(id, intent, Some(path));
        });
    }
    /// Replaces the window's document with `path`, asking about unsaved changes first.
    pub fn replace(&mut self, id: WindowId, path: Option<PathBuf>) {
        if !self.begin(id) {
            return;
        }
        self.replacement_intent(id, false, move |host, id, intent| match intent {
            Ok(Some(intent)) => host.replace_with(id, intent, path),
            Ok(None) => host.finish_replacement(id),
            Err(error) => {
                host.report(id, &error);
                host.finish_replacement(id);
            }
        });
    }
    /// Replaces the window's document with `path`, or a new one, on a worker thread.
    fn replace_with(&mut self, id: WindowId, intent: String, path: Option<PathBuf>) {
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
    pub fn reload(&mut self, id: WindowId) {
        let Some(file) = self
            .windows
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
        id: WindowId,
        opened: Result<String, String>,
        path: Option<PathBuf>,
        replacing: bool,
    ) {
        match opened {
            Ok(json) => {
                if let Some(path) = &path {
                    let _ = self.runtime.note_navigation_file(path);
                }
                self.call(
                    id,
                    "attachDocument",
                    vec![json!(json)],
                    move |host, id, result| {
                        if let Err(error) = result {
                            host.report(id, &error);
                        }
                        if replacing {
                            host.finish_replacement(id);
                        } else {
                            host.mark("editable");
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
                }
            }
        }
    }
    pub fn finish_replacement(&mut self, id: WindowId) {
        self.call(id, "cancelReplacement", vec![], |host, id, _| {
            host.end(id);
            host.focus_editor(id);
        });
    }
    pub fn focus_editor(&mut self, id: WindowId) {
        if let Some(doc) = self.windows.get(&id) {
            let _ = doc.page.focus();
        }
        self.call(id, "focusEditor", vec![], |_, _, _| {});
    }
    /// Closes a window after asking about unsaved changes.
    pub fn close_window(&mut self, id: WindowId) {
        let ready = self.windows.get(&id).is_some_and(|doc| doc.editor_ready);
        if !ready {
            return self.remove_window(id);
        }
        if !self.begin(id) {
            return;
        }
        self.replacement_intent(id, true, |host, id, intent| match intent {
            Ok(Some(intent)) => host.call(
                id,
                "closeDocument",
                vec![json!(intent)],
                |host, id, result| match result {
                    Ok(_) => host.remove_window(id),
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
    /// Quit closes each window in turn; cancelling any one keeps the app running.
    pub fn quit_all(&mut self) {
        if self.quitting {
            return;
        }
        self.quitting = true;
        self.quit_next();
    }
    pub fn quit_next(&mut self) {
        match self.windows.keys().next().copied() {
            Some(id) => self.close_window(id),
            None => self.exit = true,
        }
    }
    fn cancel_quit(&mut self) {
        self.quitting = false;
    }

    // MARK: Drafts

    /// Offers each protected draft from an earlier session: restore it in a new window,
    /// discard it, or decide later.
    pub fn restore_drafts(&mut self, announce_empty: bool) {
        let entries = match self.runtime.list_recoveries() {
            Ok(entries) => serde_json::to_value(entries).unwrap_or_default(),
            Err(error) => return eprintln!("recovery: {}", error.message),
        };
        let entries = entries.as_array().cloned().unwrap_or_default();
        if entries.is_empty() {
            if announce_empty {
                rfd::MessageDialog::new()
                    .set_title("Lino")
                    .set_description(self.text(
                        "recovery.emptyTitle",
                        "No Documents to Recover",
                        &[],
                    ))
                    .show();
            }
            return;
        }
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
                Choice::Save => self.pending.push(Initial::Restore(key)),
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
    fn first_document_shown(&mut self, id: WindowId) {
        if let Some(command) = self.options.show.take() {
            self.shell(id, &format!("command({})", script_string(&command)));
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
            self.eval(id, include_str!("verify.js"));
        }
    }
    /// Waits for one round trip to the page, so anything drawn before it is in the capture.
    pub fn take_snapshot(&self, id: WindowId) {
        let Some(doc) = self.windows.get(&id) else {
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
    pub fn capture_snapshot(&mut self, id: WindowId) {
        let Some(path) = self.options.snapshot.take() else {
            return;
        };
        #[cfg(target_os = "macos")]
        if let Some(doc) = self.windows.get(&id) {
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
