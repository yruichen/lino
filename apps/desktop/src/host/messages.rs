//! Messages between the host and its pages: calls and scripts sent to a page, and the
//! routing of what the editor and the shell send back.
use super::{script_string, Host, TabId, GENERATION};
use crate::UserEvent;
use lino_protocol::EditorPreferences;
use serde_json::{json, Value};
use std::path::PathBuf;

impl Host {
    /// Calls `window.lino[name](...args)` in a window and continues with its awaited result.
    pub fn call(
        &mut self,
        id: TabId,
        name: &str,
        args: Vec<Value>,
        then: impl FnOnce(&mut Host, TabId, Result<Value, String>) + 'static,
    ) {
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        doc.next_call += 1;
        let call = doc.next_call;
        doc.calls.insert(call, Box::new(then));
        let script = format!(
            "window.__linoHostCall({call}, {}, {})",
            json!(name),
            Value::Array(args)
        );
        if let Err(error) = doc.page.evaluate_script(&script) {
            if let Some(then) = doc.calls.remove(&call) {
                then(self, id, Err(error.to_string()));
            }
        }
    }
    pub fn command(&mut self, id: TabId, name: &str) {
        if self.tabs.get(&id).is_some_and(|doc| doc.editor_ready) {
            self.call(id, "command", vec![json!(name)], |host, id, result| {
                if let Err(error) = result {
                    host.report(id, &error);
                }
            });
        }
    }
    /// A save changed what the Papers tab shows, such as a note's flashcards or a PDF's
    /// highlights: every one lists its papers again and reads what else it shows.
    pub fn lists_changed(&mut self) {
        self.list_papers();
        for library in self.library_tabs() {
            self.shell(library, "listsChanged()");
        }
    }
    pub fn eval(&self, id: TabId, script: &str) {
        if let Some(doc) = self.tabs.get(&id) {
            let _ = doc.page.evaluate_script(script);
        }
    }
    pub fn shell(&self, id: TabId, script: &str) {
        self.eval(id, &format!("window.shell?.{script}"));
    }
    pub fn shell_update(&self, id: TabId, state: Value) {
        self.shell(id, &format!("update({state})"));
    }
    pub fn report(&self, id: TabId, message: &str) {
        // A dialog would stall an automated run; the failure shows in its report instead.
        if self.options.verifying {
            return eprintln!("error: {message}");
        }
        let dialog = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title("Lino")
            .set_description(message);
        match self.tabs.get(&id) {
            Some(doc) => dialog.set_parent(doc.window.as_ref()).show(),
            None => dialog.show(),
        };
    }

    pub fn page_message(&mut self, id: TabId, body: &str) {
        let Ok(message) = serde_json::from_str::<Value>(body) else {
            return;
        };
        if message["channel"] == "shell" {
            self.shell_message(id, &message);
        } else {
            self.editor_message(id, &message);
        }
    }
    fn editor_message(&mut self, id: TabId, message: &Value) {
        let kind = message["kind"].as_str().unwrap_or_default();
        if kind != "host-result" && message["viewGeneration"] != json!(GENERATION) {
            return;
        }
        match kind {
            "host-result" => {
                let Some(call) = message["id"].as_u64() else {
                    return;
                };
                let then = self
                    .tabs
                    .get_mut(&id)
                    .and_then(|doc| doc.calls.remove(&call));
                if let Some(then) = then {
                    match message["error"].as_str() {
                        Some(error) => then(self, id, Err(error.to_owned())),
                        None => then(self, id, Ok(message["value"].clone())),
                    }
                }
            }
            "rpc" => {
                let Some(json) = message["json"].as_str().map(str::to_owned) else {
                    return;
                };
                let runtime = self.runtime.clone();
                let proxy = self.proxy.clone();
                // Like the macOS host, each request runs off the window thread and a
                // slow save never queues edits behind it; the client orders replies.
                std::thread::spawn(move || {
                    let script = match runtime.dispatch(&json) {
                        Ok(response) => {
                            format!("window.lino.receive({})", script_string(&response))
                        }
                        Err(error) => {
                            let request = serde_json::from_str::<Value>(&json)
                                .ok()
                                .and_then(|value| value["request_id"].as_str().map(str::to_owned))
                                .unwrap_or_default();
                            format!(
                                "window.lino.transportError({}, {})",
                                script_string(&request),
                                script_string(&error.to_string())
                            )
                        }
                    };
                    let _ = proxy.send_event(UserEvent::Eval(id, script));
                });
            }
            "ready" => self.editor_ready(id),
            "document" => self.document_changed(id, message),
            "cite" => {
                if let Some(key) = message["key"].as_str() {
                    self.cite(id, key);
                }
            }
            "library-cite" => {
                if let Some(key) = message["key"].as_str() {
                    self.cite_from_library(id, key);
                }
            }
            // A DOI or arXiv identifier typed into a library: online, so off this thread.
            "look-up" => {
                let request = message["requestId"].as_str().unwrap_or_default().to_owned();
                let input = message["input"].as_str().unwrap_or_default().to_owned();
                let proxy = self.proxy.clone();
                std::thread::spawn(move || {
                    let found = lino_runtime::library::look_up(&input);
                    let script = format!(
                        "window.lino.lookupResult({}, {})",
                        script_string(&request),
                        serde_json::to_string(&found).unwrap_or_else(|_| "null".into())
                    );
                    let _ = proxy.send_event(UserEvent::Eval(id, script));
                });
            }
            // ⌘-click on a citation or reference: where the project defines it.
            "open-project-file" => self.open_project_file(
                id,
                message["path"].as_str().unwrap_or_default(),
                message["line"]
                    .as_u64()
                    .and_then(|line| u32::try_from(line).ok()),
            ),
            "clipboard-write" => {
                let request = message["requestId"].as_str().unwrap_or_default();
                let text = message["text"].as_str().unwrap_or_default();
                // Formatted copies carry HTML too; the text goes beside it for plain-text apps.
                let html = message["html"].as_str();
                let failure = arboard::Clipboard::new()
                    .and_then(|mut clipboard| match html {
                        Some(html) => clipboard.set_html(html, Some(text)),
                        None => clipboard.set_text(text),
                    })
                    .err()
                    .map(|error| error.to_string());
                self.eval(
                    id,
                    &format!(
                        "window.lino.receiveClipboard({}, {})",
                        script_string(request),
                        failure
                            .as_deref()
                            .map(script_string)
                            .unwrap_or_else(|| "null".into())
                    ),
                );
            }
            "asset-operation" => self.asset_operation(id, message),
            "error" => eprintln!(
                "editor: {}",
                message["message"].as_str().unwrap_or_default()
            ),
            _ => {}
        }
    }
    fn shell_message(&mut self, id: TabId, message: &Value) {
        match message["kind"].as_str().unwrap_or_default() {
            "ready" => {
                self.mark("shell-ready");
                self.apply_preferences(id);
                self.push_folders(id);
                let sidebar = self
                    .tabs
                    .get(&id)
                    .and_then(|tab| self.frames.get(&tab.frame))
                    .map(|entry| &entry.sidebar_view);
                self.shell_update(
                    id,
                    json!({
                        "presentation": self.presentation,
                        "sidebarView": sidebar,
                        "libraryPlace": self.library_place(),
                    }),
                );
                if let Some(frame) = self.tabs.get(&id).map(|tab| tab.frame) {
                    self.push_tabs(frame);
                }
            }
            "drag" => {
                if let Some(doc) = self.tabs.get(&id) {
                    let _ = doc.window.drag_window();
                }
            }
            "zoom" => {
                if let Some(doc) = self.tabs.get(&id) {
                    doc.window.set_maximized(!doc.window.is_maximized());
                }
            }
            "menu" => {
                if let Some(menu) = message["id"].as_str() {
                    self.menu(Some(id), menu);
                }
            }
            // A key press the page left alone, which on Linux the menus never see.
            "shortcut" => {
                if let Some(menu) = message["keys"]
                    .as_str()
                    .and_then(|keys| self.menus.shortcut(keys))
                {
                    self.menu(Some(id), &menu);
                }
            }
            // Settings ▸ Updates and the status line: check, restart or open the release.
            "updates" => self.update_message(message["action"].as_str().unwrap_or_default()),
            "presentation" => self.save_presentation(message["value"].clone()),
            "painted" => self.tab_painted(id),
            "reading-state" => self.save_reading(id, &message["state"]),
            "reading-shown" => self.reading_shown(id),
            "reading-quote" => {
                let page = message["page"].as_u64().unwrap_or(0) as u32;
                if let Some(text) = message["text"].as_str().filter(|_| page >= 1) {
                    self.quote_in_note(id, text, page);
                }
            }
            "open-library" => {
                self.open_library(Some(id), message["view"].as_str().unwrap_or("all"))
            }
            "library-shown" => self.library_shown(id),
            "picture" => self.picture_message(id, message),
            // The Papers tab's part of the reading suite, whose page reports it.
            "verify-library" if self.options.verifying => {
                for page in self.tabs.keys().filter(|page| **page != id) {
                    self.eval(*page, &format!("window.verifiedLibrary = {message}"));
                }
            }
            "open-note" => self.toggle_note(id),
            "note-shown" => self.note_visibility(id, message["shown"] == json!(true)),
            // The Review page's notes are read with the papers' lists.
            kind if kind.starts_with("paper-") || kind == "card-notes" => {
                self.paper_message(id, kind, message);
            }
            // Stands in for files dropped from the Finder, named from the folder that holds
            // the run's data folder.
            "verify-drop" if self.options.verifying => {
                let from = self.data.canonicalize().unwrap_or_default();
                if let (Some(from), Some(name)) = (from.parent(), message["name"].as_str()) {
                    self.drop_files(id, vec![from.join(name)], (0, 0));
                }
            }
            "drawn" => {
                if let Some(frame) = self.tabs.get(&id).map(|tab| tab.frame) {
                    self.reveal(frame);
                }
            }
            "pdf-click" => {
                let number = |name: &str| message[name].as_f64().unwrap_or_default();
                self.show_source(id, number("page") as u32, number("x"), number("y"));
            }
            "show-in-pdf" => {
                if let Some(line) = message["line"].as_u64() {
                    self.show_in_pdf(id, line as u32);
                }
            }
            "sidebar-view" => {
                if let Some(entry) = self
                    .tabs
                    .get(&id)
                    .and_then(|tab| self.frames.get_mut(&tab.frame))
                {
                    entry.sidebar_view = message["value"].clone();
                    // The page kept for the next tab lists the same folders ahead of time,
                    // so a file opened from the sidebar finds it as it was.
                    if let Some(spare) = entry.spare {
                        self.shell_update(spare, json!({ "sidebarView": message["value"] }));
                    }
                }
            }
            "sidebar-search" => {
                if let Some(entry) = self
                    .tabs
                    .get(&id)
                    .and_then(|tab| self.frames.get_mut(&tab.frame))
                {
                    entry.sidebar_search = message["value"].clone();
                }
            }
            "tab-select" => {
                if let Some(tab) = message["id"]
                    .as_u64()
                    .filter(|tab| self.tabs.contains_key(tab))
                {
                    self.select_tab(tab);
                }
            }
            "tab-close" => {
                if let Some(tab) = message["id"]
                    .as_u64()
                    .filter(|tab| self.tabs.contains_key(tab))
                {
                    self.close_tab(tab);
                }
            }
            "preferences" => {
                match serde_json::from_value::<EditorPreferences>(message["values"].clone()) {
                    // Only the host's own dialogs choose files: the background image and
                    // the references file earlier versions kept.
                    Ok(mut values) => {
                        values.background_image = self.preferences.values.background_image.clone();
                        values.library_path = self.preferences.values.library_path.clone();
                        self.set_preferences(id, values)
                    }
                    Err(error) => self.report(id, &error.to_string()),
                }
            }
            "navigation" => self.set_navigation(id, &message["values"]),
            "open-file" => {
                if let Some(path) = message["path"].as_str() {
                    self.open_here(id, PathBuf::from(path));
                }
            }
            "lists-changed" => self.lists_changed(),
            "open-review" => {
                if let Some(path) = message["path"].as_str() {
                    self.open_review(id, PathBuf::from(path));
                }
            }
            "open-entry" => self.open_entry(id, message["path"].as_str().unwrap_or_default()),
            "list" => self.list(id, message["path"].as_str().unwrap_or_default()),
            "backlinks" => self.backlinks(id),
            "open-at" => {
                if let (Some(path), Some(line)) = (
                    message["path"].as_str(),
                    message["line"]
                        .as_u64()
                        .and_then(|line| u32::try_from(line).ok()),
                ) {
                    self.open_at(id, PathBuf::from(path), line);
                }
            }
            kind if kind.starts_with("entry-") => self.entry_message(id, kind, message),
            "welcome" => self.welcome_message(id, message),
            "search" => self.search(
                id,
                message["id"].as_u64().unwrap_or_default(),
                message["query"].as_str().unwrap_or_default(),
            ),
            "find-in-folder" => self.find_in_folder(id, message),
            "find-in-folder-cancel" => {
                self.cancel_find_in_folder(id, message["id"].as_u64().unwrap_or_default())
            }
            "open-hit" => {
                if let (Some(path), Some(line)) = (
                    message["path"].as_str(),
                    message["line"]
                        .as_u64()
                        .and_then(|line| u32::try_from(line).ok()),
                ) {
                    self.open_hit(id, path, line);
                }
            }
            "choose-folder" => self.choose_folder(id),
            "place-latex-project" => {
                if let (Some(name), Some(template)) =
                    (message["name"].as_str(), message["template"].as_str())
                {
                    self.place_latex_project(id, name, template);
                }
            }
            "switch-folder" => {
                if let Some(root) = message["root"].as_str() {
                    self.open_folder(id, std::path::Path::new(root));
                }
            }
            "get-tex" => crate::latex::open_tex_download(),
            // The source changed in the editor; the project's structure may have too.
            "latex-project" => self.read_project(id),
            "choose-main" => {
                self.choose_main(id, message["path"].as_str(), message["entry"].as_str())
            }
            "set-latex-program" => {
                if let Some(engine) = message["engine"].as_str() {
                    self.set_latex_program(id, engine);
                }
            }
            "open-project-file" => self.open_project_file(
                id,
                message["path"].as_str().unwrap_or_default(),
                message["line"]
                    .as_u64()
                    .and_then(|line| u32::try_from(line).ok()),
            ),
            "reveal-folder" => {
                if let Some(root) = self.root(id) {
                    crate::files::open_externally(std::path::Path::new(&root), true);
                }
            }
            "reload" => self.reload(id),
            "background" => self.choose_background(id, message["remove"] == json!(true)),
            "import-theme" => self.import_theme(id),
            "library" => {
                self.library_folder_action(id, message["action"].as_str().unwrap_or_default())
            }
            "export-theme" => self.export_theme(id),
            "verify-report" => self.verify_report(id, message),
            // Stands in for another app editing the open file during `--verify`.
            "verify-touch" if self.options.verifying => {
                if let Some(path) = self
                    .tabs
                    .get(&id)
                    .and_then(|doc| doc.document.session.clone())
                    .and_then(|session| self.runtime.document_path(&session).ok().flatten())
                {
                    let text = std::fs::read_to_string(&path).unwrap_or_default();
                    let _ = std::fs::write(&path, format!("{text}\nexternal-change\n"));
                }
            }
            "error" => eprintln!("shell: {}", message["message"].as_str().unwrap_or_default()),
            _ => {}
        }
    }
}
