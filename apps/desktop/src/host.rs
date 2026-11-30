//! The application: shared services, one page per window, menus and message routing.
//! Each window holds one document, as in the macOS host.
use crate::{assets, menus, theme, UserEvent};
use lino_protocol::{EditorPreferences, PreferenceSnapshot};
use lino_runtime::{workspace::WorkspaceRuntime, DocumentRuntime, DocumentWatch};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{atomic::AtomicBool, Arc, Mutex},
    time::Instant,
};
use tao::{
    dpi::{LogicalPosition, LogicalSize},
    event_loop::{EventLoopProxy, EventLoopWindowTarget},
    window::{Theme, Window, WindowBuilder, WindowId},
};
use wry::{DragDropEvent, Rect, WebView, WebViewBuilder};

/// The page reads this generation; each window keeps one page for its lifetime.
pub const GENERATION: u64 = 1;

pub type Continuation = Box<dyn FnOnce(&mut Host, WindowId, Result<Value, String>)>;

/// What a new window shows once its editor is ready.
#[derive(Clone, Debug)]
pub enum Initial {
    New,
    Open(PathBuf),
    Restore(String),
}

#[derive(Default)]
pub struct DocumentState {
    pub has_file: bool,
    pub label: Option<String>,
    pub session: Option<String>,
    pub file_ref: Option<String>,
}

pub struct DocWindow {
    pub window: Window,
    pub page: WebView,
    pub calls: HashMap<u64, Continuation>,
    pub next_call: u64,
    pub editor_ready: bool,
    pub busy: bool,
    pub document: DocumentState,
    pub folder: Option<Arc<WorkspaceRuntime>>,
    pub search: Arc<AtomicBool>,
    pub initial: Option<Initial>,
    /// The watched file and its watcher; replaced when the document's file changes.
    pub watch: Option<(String, String, DocumentWatch)>,
    pub external: String,
}

pub struct Options {
    pub started: Instant,
    pub timing: bool,
    pub snapshot: Option<PathBuf>,
    pub show: Option<String>,
    /// `--verify`: the smoke test is still to start.
    pub verify: bool,
    /// `--verify`: exports skip the save dialog and land in the shown folder.
    pub verifying: bool,
}

pub struct Host {
    pub runtime: Arc<DocumentRuntime>,
    pub proxy: EventLoopProxy<UserEvent>,
    pub menus: menus::Menus,
    pub preferences: PreferenceSnapshot,
    pub windows: HashMap<WindowId, DocWindow>,
    pub active: Option<WindowId>,
    pub data: PathBuf,
    /// Sidebar width, page and visibility, shared by new windows and kept across launches.
    pub presentation: Value,
    pub options: Options,
    /// Windows asked for while handling a message; created by the event loop.
    pub pending: Vec<Initial>,
    /// Hidden pages laying out exports for PDF and printing, and those waiting to start.
    pub prints: HashMap<WindowId, crate::print::PrintSurface>,
    pub print_requests: Vec<crate::print::PrintRequest>,
    pub quitting: bool,
    pub exit: bool,
}

pub fn script_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".into())
}

/// The interface locale: the chosen language, or the system's for "system".
pub fn locale(values: &EditorPreferences) -> String {
    crate::i18n::resolve(&values.language)
}

fn page_script(locale: &str, background: &str, text: &str, dark: bool) -> String {
    format!(
        r#"window.__linoViewGeneration = {GENERATION};
window.__linoLocale = {locale};
window.__linoNativeSearch = false;
window.__linoHostCall = async (id, name, args) => {{
  let reply;
  try {{
    const value = await window.lino[name](...args);
    reply = {{ kind: 'host-result', id, value: value === undefined ? null : value }};
  }} catch (error) {{
    const message = window.lino?.formatFailure ? window.lino.formatFailure(error) : String(error);
    reply = {{ kind: 'host-result', id, error: message }};
  }}
  window.ipc.postMessage(JSON.stringify(reply));
}};
document.addEventListener('DOMContentLoaded', () => {{
  const root = document.documentElement;
  root.style.setProperty('--ot-background', {background});
  root.style.setProperty('--ot-text', {text});
  root.style.setProperty('--bg', {background});
  root.style.colorScheme = '{scheme}';
}});"#,
        locale = script_string(locale),
        background = script_string(background),
        text = script_string(text),
        scheme = if dark { "dark" } else { "light" },
    )
}

impl Host {
    pub fn mark(&self, event: &str) {
        if self.options.timing {
            println!(
                "{{\"event\":\"{event}\",\"ms\":{:.1}}}",
                self.options.started.elapsed().as_secs_f64() * 1000.0
            );
        }
    }
    pub fn dark_for(&self, window: &Window) -> bool {
        match self.preferences.values.theme.as_str() {
            "dark" => true,
            "light" => false,
            _ => window.theme() == Theme::Dark,
        }
    }

    // MARK: Windows

    pub fn create_window(
        &mut self,
        target: &EventLoopWindowTarget<UserEvent>,
        initial: Initial,
    ) -> Result<WindowId, String> {
        let builder = WindowBuilder::new()
            .with_title("Lino")
            .with_inner_size(LogicalSize::new(1180.0, 780.0))
            .with_min_inner_size(LogicalSize::new(640.0, 420.0));
        #[cfg(target_os = "macos")]
        let builder = {
            use tao::platform::macos::WindowBuilderExtMacOS;
            builder
                .with_titlebar_transparent(true)
                .with_fullsize_content_view(true)
                .with_title_hidden(true)
                .with_traffic_light_inset(LogicalPosition::new(16.0, 21.0))
        };
        // New windows step down and right from the active one, as document windows do.
        let builder = match self
            .active
            .and_then(|id| self.windows.get(&id))
            .and_then(|active| active.window.outer_position().ok())
        {
            Some(position) => builder.with_position(tao::dpi::PhysicalPosition::new(
                position.x + 28,
                position.y + 28,
            )),
            None => builder,
        };
        let window = builder.build(target).map_err(|error| error.to_string())?;
        #[cfg(target_os = "windows")]
        unsafe {
            use tao::platform::windows::WindowExtWindows;
            let _ = self.menus.bar.init_for_hwnd(window.hwnd() as _);
        }
        let id = window.id();
        let palettes = theme::palettes(&self.preferences.values);
        let dark = self.dark_for(&window);
        let colors = if dark {
            &palettes.dark
        } else {
            &palettes.light
        };
        let color = |role: &str| {
            colors
                .get(role)
                .and_then(Value::as_str)
                .unwrap_or("#ffffff")
                .to_owned()
        };
        window.set_background_color(Some(theme::rgba(colors, "bg")));
        let page_proxy = Mutex::new(self.proxy.clone());
        let drop_proxy = Mutex::new(self.proxy.clone());
        let image_runtime = self.runtime.clone();
        let appearance_runtime = self.runtime.clone();
        let size = window.inner_size().to_logical::<f64>(window.scale_factor());
        let page = WebViewBuilder::new()
            .with_url(assets::page("editor/shell.html"))
            .with_bounds(Rect {
                position: LogicalPosition::new(0.0, 0.0).into(),
                size: LogicalSize::new(size.width, size.height).into(),
            })
            .with_custom_protocol(assets::SCHEME.into(), |_, request| assets::serve(request))
            .with_asynchronous_custom_protocol(
                assets::IMAGE_SCHEME.into(),
                move |_, request, responder| {
                    assets::serve_image(image_runtime.clone(), request, responder)
                },
            )
            .with_asynchronous_custom_protocol(
                assets::APPEARANCE_SCHEME.into(),
                move |_, request, responder| {
                    assets::serve_background(&appearance_runtime, request, responder)
                },
            )
            .with_initialization_script(page_script(
                &locale(&self.preferences.values),
                &color("bg"),
                &color("text"),
                dark,
            ))
            .with_background_color(theme::rgba(colors, "bg"))
            .with_navigation_handler(|url| url.starts_with(&assets::page("")))
            .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
            .with_drag_drop_handler(move |event| match event {
                DragDropEvent::Drop { paths, position } => {
                    if let Ok(proxy) = drop_proxy.lock() {
                        let _ = proxy.send_event(UserEvent::Drop(id, paths, position));
                    }
                    true
                }
                // Let the page show where a drop will land.
                _ => false,
            })
            .with_devtools(cfg!(debug_assertions))
            .with_ipc_handler(move |request| {
                if let Ok(proxy) = page_proxy.lock() {
                    let _ = proxy.send_event(UserEvent::Page(id, request.into_body()));
                }
            })
            .build_as_child(&window)
            .map_err(|error| error.to_string())?;
        let first = self
            .runtime
            .navigation()
            .ok()
            .and_then(|snapshot| {
                snapshot.values.locations.iter().find_map(|location| {
                    WorkspaceRuntime::open(std::path::Path::new(location)).ok()
                })
            })
            .map(Arc::new);
        self.windows.insert(
            id,
            DocWindow {
                window,
                page,
                calls: HashMap::new(),
                next_call: 0,
                editor_ready: false,
                busy: false,
                document: DocumentState::default(),
                folder: None,
                search: Arc::new(AtomicBool::new(false)),
                initial: Some(initial),
                watch: None,
                external: "unchanged".into(),
            },
        );
        self.active = Some(id);
        self.show_folder(id, first);
        Ok(id)
    }
    pub fn layout(&self, id: WindowId) {
        let Some(doc) = self.windows.get(&id) else {
            return;
        };
        let size = doc
            .window
            .inner_size()
            .to_logical::<f64>(doc.window.scale_factor());
        let _ = doc.page.set_bounds(Rect {
            position: LogicalPosition::new(0.0, 0.0).into(),
            size: LogicalSize::new(size.width, size.height).into(),
        });
    }
    /// Drops the window and its page; with none left, quits unless macOS keeps the app open.
    pub fn remove_window(&mut self, id: WindowId) {
        if let Some(doc) = self.windows.remove(&id) {
            if let Some(folder) = &doc.folder {
                folder.unwatch();
            }
        }
        if self.active == Some(id) {
            self.active = self.windows.keys().next().copied();
        }
        if self.quitting {
            self.quit_next();
        } else if self.windows.is_empty() && !cfg!(target_os = "macos") {
            self.exit = true;
        }
    }

    // MARK: Page calls

    /// Calls `window.lino[name](...args)` in a window and continues with its awaited result.
    pub fn call(
        &mut self,
        id: WindowId,
        name: &str,
        args: Vec<Value>,
        then: impl FnOnce(&mut Host, WindowId, Result<Value, String>) + 'static,
    ) {
        let Some(doc) = self.windows.get_mut(&id) else {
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
    pub fn command(&mut self, id: WindowId, name: &str) {
        if self.windows.get(&id).is_some_and(|doc| doc.editor_ready) {
            self.call(id, "command", vec![json!(name)], |host, id, result| {
                if let Err(error) = result {
                    host.report(id, &error);
                }
            });
        }
    }
    pub fn eval(&self, id: WindowId, script: &str) {
        if let Some(doc) = self.windows.get(&id) {
            let _ = doc.page.evaluate_script(script);
        }
    }
    pub fn shell(&self, id: WindowId, script: &str) {
        self.eval(id, &format!("window.shell?.{script}"));
    }
    pub fn shell_update(&self, id: WindowId, state: Value) {
        self.shell(id, &format!("update({state})"));
    }
    pub fn report(&self, id: WindowId, message: &str) {
        // A dialog would stall an automated run; the failure shows in its report instead.
        if self.options.verifying {
            return eprintln!("error: {message}");
        }
        let dialog = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title("Lino")
            .set_description(message);
        match self.windows.get(&id) {
            Some(doc) => dialog.set_parent(&doc.window).show(),
            None => dialog.show(),
        };
    }

    // MARK: Preferences and presentation

    /// Native window colours, the menu check and everything the page draws from preferences.
    pub fn apply_preferences(&self, id: WindowId) {
        let Some(doc) = self.windows.get(&id) else {
            return;
        };
        let values = &self.preferences.values;
        doc.window.set_theme(match values.theme.as_str() {
            "dark" => Some(Theme::Dark),
            "light" => Some(Theme::Light),
            _ => None,
        });
        let palettes = theme::palettes(values);
        let colors = if self.dark_for(&doc.window) {
            &palettes.dark
        } else {
            &palettes.light
        };
        doc.window
            .set_background_color(Some(theme::rgba(colors, "bg")));
        self.menus
            .compact
            .set_checked(values.interface_density == "compact");
        self.shell_update(
            id,
            json!({
                "palette": { "light": palettes.light, "dark": palettes.dark },
                "themes": theme::choices(values),
                "preferences": self.preferences,
                "strings": crate::i18n::table(&locale(values)),
            }),
        );
    }
    pub fn set_preferences(&mut self, origin: WindowId, values: EditorPreferences) {
        let language_changed = values.language != self.preferences.values.language;
        match self
            .runtime
            .update_preferences(&self.preferences.revision, values)
        {
            Ok(snapshot) => {
                self.preferences = snapshot;
                let json = serde_json::to_string(&self.preferences).unwrap_or_default();
                let locale = locale(&self.preferences.values);
                if language_changed {
                    self.rebuild_menus();
                }
                for id in self.windows.keys().copied().collect::<Vec<_>>() {
                    self.apply_preferences(id);
                    if self.windows[&id].editor_ready {
                        self.call(id, "applyPreferences", vec![json!(json)], |host, id, r| {
                            if let Err(error) = r {
                                host.report(id, &error);
                            }
                        });
                        if language_changed {
                            self.call(id, "setLocale", vec![json!(locale)], |_, _, _| {});
                        }
                    }
                }
            }
            Err(error) => {
                self.report(origin, &error.message);
                // Redraw from the confirmed values so the control shows what was kept.
                self.apply_preferences(origin);
            }
        }
    }
    pub fn save_presentation(&mut self, value: Value) {
        self.presentation = value;
        let _ = std::fs::write(
            self.data.join("window.json"),
            serde_json::to_vec_pretty(&self.presentation).unwrap_or_default(),
        );
    }

    // MARK: Messages

    pub fn page_message(&mut self, id: WindowId, body: &str) {
        let Ok(message) = serde_json::from_str::<Value>(body) else {
            return;
        };
        if message["channel"] == "shell" {
            self.shell_message(id, &message);
        } else {
            self.editor_message(id, &message);
        }
    }
    fn editor_message(&mut self, id: WindowId, message: &Value) {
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
                    .windows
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
            "clipboard-write" => {
                let request = message["requestId"].as_str().unwrap_or_default();
                let text = message["text"].as_str().unwrap_or_default();
                let failure = arboard::Clipboard::new()
                    .and_then(|mut clipboard| clipboard.set_text(text))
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
    fn shell_message(&mut self, id: WindowId, message: &Value) {
        match message["kind"].as_str().unwrap_or_default() {
            "ready" => {
                self.mark("shell-ready");
                self.apply_preferences(id);
                self.push_folders(id);
                self.shell_update(id, json!({ "presentation": self.presentation }));
            }
            "drag" => {
                if let Some(doc) = self.windows.get(&id) {
                    let _ = doc.window.drag_window();
                }
            }
            "zoom" => {
                if let Some(doc) = self.windows.get(&id) {
                    doc.window.set_maximized(!doc.window.is_maximized());
                }
            }
            "menu" => {
                if let Some(menu) = message["id"].as_str() {
                    self.menu(Some(id), menu);
                }
            }
            "presentation" => self.save_presentation(message["value"].clone()),
            "preferences" => {
                match serde_json::from_value::<EditorPreferences>(message["values"].clone()) {
                    Ok(values) => self.set_preferences(id, values),
                    Err(error) => self.report(id, &error.to_string()),
                }
            }
            "navigation" => self.set_navigation(id, &message["values"]),
            "open-file" => {
                if let Some(path) = message["path"].as_str() {
                    self.open_here(id, PathBuf::from(path));
                }
            }
            "open-entry" => self.open_entry(id, message["path"].as_str().unwrap_or_default()),
            "list" => self.list(id, message["path"].as_str().unwrap_or_default()),
            "search" => self.search(
                id,
                message["id"].as_u64().unwrap_or_default(),
                message["query"].as_str().unwrap_or_default(),
            ),
            "choose-folder" => self.choose_folder(id),
            "switch-folder" => {
                if let Some(root) = message["root"].as_str() {
                    self.open_folder(id, std::path::Path::new(root));
                }
            }
            "reveal-folder" => {
                if let Some(root) = self.root(id) {
                    crate::files::open_externally(std::path::Path::new(&root), true);
                }
            }
            "reload" => self.reload(id),
            "background" => self.choose_background(id, message["remove"] == json!(true)),
            "import-theme" => self.import_theme(id),
            "export-theme" => self.export_theme(id),
            "verify-report" => self.verify_report(id, message),
            // Stands in for another app editing the open file during `--verify`.
            "verify-touch" if self.options.verifying => {
                if let Some(path) = self
                    .windows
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

    // MARK: Menus

    /// Menus are built in the interface language, so a language change rebuilds them.
    pub fn rebuild_menus(&mut self) {
        let values = &self.preferences.values;
        match menus::build(values.interface_density == "compact", &locale(values)) {
            Ok(menus) => {
                #[cfg(target_os = "macos")]
                menus.bar.init_for_nsapp();
                #[cfg(target_os = "windows")]
                for doc in self.windows.values() {
                    use tao::platform::windows::WindowExtWindows;
                    // SAFETY: the handle belongs to a live window of this process.
                    let _ = unsafe { menus.bar.init_for_hwnd(doc.window.hwnd() as _) };
                }
                self.menus = menus;
            }
            Err(error) => eprintln!("menus: {error}"),
        }
    }
    pub fn text(&self, key: &str, fallback: &str, arguments: &[&str]) -> String {
        crate::i18n::t(&locale(&self.preferences.values), key, fallback, arguments)
    }

    pub fn menu(&mut self, origin: Option<WindowId>, menu: &str) {
        let target = origin.or(self.active);
        match menu {
            "quit" => self.quit_all(),
            "new" | "new-window" => self.pending.push(Initial::New),
            "open" => {
                if let Some(path) = rfd::FileDialog::new()
                    .add_filter(
                        "Documents",
                        &["md", "markdown", "mdown", "mkd", "txt", "tex"],
                    )
                    .pick_file()
                {
                    self.open_path(target, path);
                }
            }
            "restore-draft" => self.restore_drafts(true),
            _ => {}
        }
        let Some(id) = target.filter(|id| self.windows.contains_key(id)) else {
            return;
        };
        match menu {
            "open-folder" => self.choose_folder(id),
            "save" => self.save_command(id, false),
            "save-as" => self.save_command(id, true),
            "close" => self.close_window(id),
            "reload" => self.reload(id),
            "export-html" => self.export(id, crate::export::Format::Html),
            "export-pdf" => self.export(id, crate::export::Format::Pdf),
            "print" => self.export(id, crate::export::Format::Print),
            "quick-open" | "command-palette" | "settings" | "toggle-sidebar" => {
                self.shell(id, &format!("command({})", script_string(menu)));
            }
            "compact" => {
                let mut values = self.preferences.values.clone();
                values.interface_density = if self.menus.compact.is_checked() {
                    "compact"
                } else {
                    "comfortable"
                }
                .into();
                self.set_preferences(id, values);
            }
            "find" => self.command(id, "find"),
            "undo" | "redo" | "toggle-source" | "zoom-in" | "zoom-out" | "zoom-reset" => {
                self.command(id, menu)
            }
            _ => {}
        }
    }

    // MARK: Verification

    fn verify_report(&mut self, id: WindowId, message: &Value) {
        let mut passed: Vec<Value> = message["passed"].as_array().cloned().unwrap_or_default();
        let mut failed: Vec<Value> = message["failed"].as_array().cloned().unwrap_or_default();
        let saved = self.root(id).and_then(|root| {
            std::fs::read_to_string(std::path::Path::new(&root).join(message["file"].as_str()?))
                .ok()
        });
        let mut check = |name: &str, ok: bool| {
            if ok {
                passed.push(json!(name))
            } else {
                failed.push(json!(name))
            }
        };
        check(
            "saved-file-contains-the-edit",
            matches!((saved, message["text"].as_str()), (Some(saved), Some(text)) if saved.contains(text)),
        );
        let root = self.root(id).map(PathBuf::from).unwrap_or_default();
        let exported = |name: &str| std::fs::read(root.join(name)).unwrap_or_default();
        check(
            "html-export-is-a-page",
            String::from_utf8_lossy(&exported("Ideas.html")).contains("<html"),
        );
        check(
            "pdf-export-is-a-pdf",
            exported("Ideas.pdf").starts_with(b"%PDF-"),
        );
        check("new-window-opens", self.windows.len() >= 2);
        check(
            "sidebar-width-is-remembered",
            self.data.join("window.json").is_file(),
        );
        let drafts = std::fs::read_dir(self.data.join("Recovery"))
            .map(|entries| {
                entries
                    .flatten()
                    .filter(|entry| entry.file_name().to_string_lossy().ends_with(".recovery"))
                    .count()
            })
            .unwrap_or(0);
        check("unsaved-edit-is-kept-as-a-draft", drafts > 0);
        println!("{}", json!({ "passed": passed, "failed": failed }));
        std::process::exit(if failed.is_empty() { 0 } else { 1 });
    }
}
