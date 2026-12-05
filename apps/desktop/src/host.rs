//! The application: shared services, windows of tabs, menus and message routing.
//! Each tab is one page holding one document; a window shows one of its tabs at a time.
use crate::{assets, menus, theme, UserEvent};
use lino_protocol::{EditorPreferences, PreferenceSnapshot};
use lino_runtime::{workspace::WorkspaceRuntime, DocumentRuntime, DocumentWatch};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    rc::Rc,
    sync::{atomic::AtomicBool, Arc, Mutex},
    time::Instant,
};
use tao::{
    dpi::{LogicalPosition, LogicalSize},
    event_loop::{EventLoopProxy, EventLoopWindowTarget},
    window::{Theme, Window, WindowBuilder, WindowId},
};
use wry::{DragDropEvent, Rect, WebView, WebViewBuilder};

/// The page reads this generation; each tab keeps one page for its lifetime.
pub const GENERATION: u64 = 1;

/// A tab: one page and its document. Ids are never reused, so late replies to a closed
/// tab find nothing.
pub type TabId = u64;

pub type Continuation = Box<dyn FnOnce(&mut Host, TabId, Result<Value, String>)>;

/// What a new window shows once its editor is ready.
#[derive(Clone, Debug)]
pub enum Initial {
    New,
    /// A new document with the welcome page over it (see welcome.rs).
    Welcome,
    Open(PathBuf),
    Restore(String),
}

/// Where a requested document opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Placement {
    /// A new tab in the active window, or a new window when there is none.
    Tab,
    Window,
    /// A tab at the end of the active window that stays behind the shown one, so files
    /// opened together keep their order whichever loads first.
    Background,
}

#[derive(Default)]
pub struct DocumentState {
    pub has_file: bool,
    pub dirty: bool,
    pub saving: bool,
    pub latex: bool,
    pub bibliography: bool,
    pub label: Option<String>,
    pub session: Option<String>,
    pub file_ref: Option<String>,
}

/// A window: its tabs in strip order, the one shown, and the folder its sidebars show.
pub struct Frame {
    /// A closed tab's page, kept in view until the tab replacing it has painted. Declared
    /// first so it is dropped before the window.
    pub retiring: Option<WebView>,
    pub window: Rc<Window>,
    pub tabs: Vec<TabId>,
    /// The chosen tab; menus and keys act on it.
    pub active: TabId,
    /// The tab in view. It differs from `active` for the frame or two a newly chosen tab
    /// takes to paint, so the window never shows a page that has not drawn yet.
    pub shown: TabId,
    pub folder: Option<Arc<WorkspaceRuntime>>,
    /// A loaded, hidden page with no document, outside the strip. Loading a page takes a
    /// few hundred milliseconds, so the next new tab takes this one and opens at once.
    pub spare: Option<TabId>,
    /// The sidebar's open folders and scroll position, shared by the window's tabs so
    /// switching tabs keeps the sidebar where it was.
    pub sidebar_view: Value,
    /// Whether the window can be seen. A new window stays transparent until its first
    /// document, background and fonts have drawn, so it appears once, whole.
    pub revealed: bool,
}
impl Frame {
    /// Every page in the window: its tabs and the spare.
    pub fn pages(&self) -> Vec<TabId> {
        self.tabs.iter().copied().chain(self.spare).collect()
    }
}

pub struct Tab {
    /// The window this tab belongs to, shared with its other tabs for dialogs and chrome.
    pub window: Rc<Window>,
    pub frame: WindowId,
    pub page: WebView,
    pub calls: HashMap<u64, Continuation>,
    pub next_call: u64,
    pub editor_ready: bool,
    pub busy: bool,
    pub document: DocumentState,
    pub search: Arc<AtomicBool>,
    /// The document to open once the editor is ready; none for a spare page.
    pub initial: Option<Initial>,
    /// A new tab is chosen at once but stays out of view, behind the shown one, until its
    /// document is in place; it then comes into view if it is still the chosen tab.
    pub reveal: bool,
    /// From the moment a tab is asked for until its document (or PDF) is in place.
    pub opening: bool,
    /// Closed while its document was on its way: it closes once the document is in place,
    /// so the document's session closes with it.
    pub close_when_open: bool,
    /// Shows the welcome page once its new document is in place.
    pub welcome: bool,
    /// The number an untitled document goes by ("Untitled 2"), taken when it opens and
    /// kept until it has a file; 0 before it opens.
    pub untitled: u32,
    /// The PDF this tab reads. A reading tab has no editor document.
    pub reading: Option<PathBuf>,
    /// The watched file and its watcher; replaced when the document's file changes.
    pub watch: Option<(String, String, DocumentWatch)>,
    pub external: String,
    /// A LaTeX document's project, as last read; its compile belongs to the main file.
    pub project: Option<TabProject>,
    /// Counts reads of the project, so only the latest one is shown.
    pub project_reads: u64,
    /// A compile asked for before the project was read runs once it is.
    pub compile_waiting: bool,
}

/// A LaTeX document's place in its project.
pub struct TabProject {
    /// The folder the project's paths are relative to.
    pub folder: PathBuf,
    /// The main file a compile typesets; none while one must be chosen.
    pub main: Option<PathBuf>,
    /// The main files to choose from, as the view lists them.
    pub candidates: Vec<(String, PathBuf)>,
    /// This document, relative to `folder`.
    pub current: String,
    /// The `.bib` files the project reads that exist, in reading order.
    pub bibliographies: Vec<PathBuf>,
}

/// One main file's compile, shared by every tab showing one of its documents.
pub struct ProjectBuild {
    /// Names its PDF and log for the page server.
    pub key: u64,
    /// The compile in progress or last finished; a newer one cancels it.
    pub job: Option<Arc<lino_runtime::CompileJob>>,
    /// What the preview last showed, for documents of the project opened later.
    pub shown: Option<Value>,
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
    /// `--verify` on a `.tex` file: the LaTeX compile and preview suite.
    pub verify_latex: bool,
    /// `--verify` on a `.tex` file without `\documentclass`, a chapter: the project suite.
    pub verify_project: bool,
    /// `--verify` on a `.bib` file: the library suite.
    pub verify_bibliography: bool,
    /// `--verify` on a `.pdf` file: the reading suite.
    pub verify_reading: bool,
    /// `--verify` and `--snapshot` run in the background unless `--foreground` is given:
    /// no Dock icon, never active, windows transparent and passing clicks through, so
    /// the person at the computer keeps working while the page lays out and draws.
    pub background: bool,
}

pub struct Host {
    pub runtime: Arc<DocumentRuntime>,
    pub proxy: EventLoopProxy<UserEvent>,
    pub menus: menus::Menus,
    pub preferences: PreferenceSnapshot,
    pub frames: HashMap<WindowId, Frame>,
    pub tabs: HashMap<TabId, Tab>,
    pub next_tab: TabId,
    /// The shown tab of the focused window.
    pub active: Option<TabId>,
    /// The LaTeX document last shown, in any window: a bibliography's Cite writes there.
    pub latex_recent: Option<TabId>,
    /// Windows closing tab by tab; cancelling any tab's close keeps the rest.
    pub closing: HashSet<WindowId>,
    pub data: PathBuf,
    /// Sidebar width, page and visibility, shared by new windows and kept across launches.
    pub presentation: Value,
    pub options: Options,
    /// Documents asked for while handling a message; the event loop places them, since a
    /// new window needs it.
    pub pending: Vec<(Placement, Initial)>,
    /// Set once the app has finished launching; until then, files asked for wait so the
    /// launch can decide what opens.
    pub launched: bool,
    /// Hidden pages laying out exports for PDF and printing, and those waiting to start.
    // Printing surfaces exist only on macOS; elsewhere printing reports that it is missing.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub prints: HashMap<WindowId, crate::print::PrintSurface>,
    pub pdfs: assets::CompiledPdfs,
    /// LaTeX compiles by main file.
    pub builds: HashMap<PathBuf, ProjectBuild>,
    pub next_build: u64,
    /// A file asked for at a line (from the PDF or the project's structure): the line is
    /// shown once the file opens.
    pub arrival: Option<(PathBuf, u32)>,
    pub print_requests: Vec<crate::print::PrintRequest>,
    /// Reading state writes beside PDFs, one at a time, latest first.
    pub reading_writes: crate::reading::ReadingWrites,
    pub next_reading_write: u64,
    /// The page a link asked a PDF to open at, until its reading tab has begun.
    pub reading_jumps: HashMap<PathBuf, u32>,
    /// Reading tabs whose note is attached but put away; and those attaching one.
    pub notes_hidden: HashSet<TabId>,
    pub notes_attaching: HashSet<TabId>,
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

/// Where the window buttons sit: centred in the page's title bar, which is 44 points
/// tall, or 36 in the compact density (`--titlebar` in the shell's stylesheet).
#[cfg(target_os = "macos")]
fn traffic_lights(values: &EditorPreferences) -> LogicalPosition<f64> {
    let compact = values.interface_density == "compact";
    LogicalPosition::new(16.0, if compact { 17.0 } else { 21.0 })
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

    // MARK: Windows and tabs

    /// A new window holding one tab with `initial`.
    pub fn create_window(
        &mut self,
        target: &EventLoopWindowTarget<UserEvent>,
        initial: Initial,
    ) -> Result<TabId, String> {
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
                .with_traffic_light_inset(traffic_lights(&self.preferences.values))
        };
        // New windows step down and right from the active one, as document windows do.
        let builder = match self
            .active
            .and_then(|id| self.tabs.get(&id))
            .and_then(|active| active.window.outer_position().ok())
        {
            Some(position) => builder.with_position(tao::dpi::PhysicalPosition::new(
                position.x + 28,
                position.y + 28,
            )),
            None => builder,
        };
        // The window appears once its first tab has drawn: until then the sidebar, the
        // document, its maths and the background would otherwise arrive one by one.
        let window = builder
            .with_visible(!cfg!(target_os = "macos"))
            .build(target)
            .map_err(|error| error.to_string())?;
        Self::set_window_shown(&window, false);
        #[cfg(target_os = "macos")]
        if self.options.background {
            use tao::platform::macos::WindowExtMacOS;
            // SAFETY: tao hands out its live NSWindow, adjusted on the main thread.
            let native = unsafe { &*(window.ns_window() as *const objc2_app_kit::NSWindow) };
            native.setIgnoresMouseEvents(true);
        }
        #[cfg(target_os = "macos")]
        window.set_visible(true);
        {
            // A page that never reports drawing still lets its window appear. A cold
            // launch draws in about two seconds, so this stays clear of it.
            let proxy = self.proxy.clone();
            let frame = window.id();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(3000));
                let _ = proxy.send_event(UserEvent::Reveal(frame));
            });
        }
        #[cfg(target_os = "windows")]
        unsafe {
            use tao::platform::windows::WindowExtWindows;
            let _ = self.menus.bar.init_for_hwnd(window.hwnd() as _);
        }
        let palettes = theme::palettes(&self.preferences.values);
        let colors = if self.dark_for(&window) {
            &palettes.dark
        } else {
            &palettes.light
        };
        window.set_background_color(Some(theme::rgba(colors, "bg")));
        let frame = window.id();
        let folder = self
            .runtime
            .navigation()
            .ok()
            .and_then(|snapshot| {
                snapshot.values.locations.iter().find_map(|location| {
                    WorkspaceRuntime::open(std::path::Path::new(location)).ok()
                })
            })
            .map(Arc::new);
        self.frames.insert(
            frame,
            Frame {
                retiring: None,
                window: Rc::new(window),
                tabs: Vec::new(),
                active: 0,
                shown: 0,
                folder: None,
                spare: None,
                sidebar_view: Value::Null,
                revealed: false,
            },
        );
        let tab = self.add_tab(frame, initial, false)?;
        self.show_folder(frame, folder);
        Ok(tab)
    }
    /// A new tab after the chosen one in `frame`, from the spare page when there is one.
    /// It is chosen at once, so the strip and the keys follow it, while the shown tab stays
    /// in view until the new tab's document is in place; a window's first tab shows at once.
    /// A background tab goes last and is never brought forward.
    pub fn add_tab(
        &mut self,
        frame: WindowId,
        initial: Initial,
        background: bool,
    ) -> Result<TabId, String> {
        let Some(entry) = self.frames.get_mut(&frame) else {
            return Err("The window has closed.".into());
        };
        let first = entry.tabs.is_empty();
        let id = match entry.spare.take() {
            Some(id) => id,
            None => self.create_page(frame)?,
        };
        self.mark("tab");
        let ready = match self.tabs.get_mut(&id) {
            Some(tab) => {
                tab.initial = Some(initial);
                tab.reveal = !first && !background;
                tab.opening = true;
                tab.editor_ready
            }
            None => return Err("The window has closed.".into()),
        };
        if let Some(entry) = self.frames.get_mut(&frame) {
            // After the chosen tab, which is the last new tab when several are asked for in
            // quick succession, so they keep the order they were asked for in.
            let at = entry
                .tabs
                .iter()
                .position(|tab| *tab == entry.active)
                .filter(|_| !background)
                .map_or(entry.tabs.len(), |index| index + 1);
            entry.tabs.insert(at, id);
        }
        if background && !first {
            self.push_tabs(frame);
        } else {
            self.select_tab(id);
        }
        // A spare page that is already ready opens the document now; otherwise its ready
        // message does.
        if ready {
            self.open_initial(id);
        }
        Ok(id)
    }
    /// Loads a hidden spare page for the window's next tab, unless it has one.
    pub fn prepare_spare(&mut self, frame: WindowId) {
        if self
            .frames
            .get(&frame)
            .is_none_or(|entry| entry.spare.is_some())
        {
            return;
        }
        match self.create_page(frame) {
            Ok(id) => {
                if let Some(entry) = self.frames.get_mut(&frame) {
                    entry.spare = Some(id);
                }
            }
            Err(error) => eprintln!("spare page: {error}"),
        }
    }
    /// A hidden page in `frame`, not yet in its strip.
    fn create_page(&mut self, frame: WindowId) -> Result<TabId, String> {
        let Some(window) = self.frames.get(&frame).map(|frame| frame.window.clone()) else {
            return Err("The window has closed.".into());
        };
        self.next_tab += 1;
        let id = self.next_tab;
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
        let page_proxy = Mutex::new(self.proxy.clone());
        let drop_proxy = Mutex::new(self.proxy.clone());
        let image_runtime = self.runtime.clone();
        let pdfs = self.pdfs.clone();
        let appearance_runtime = self.runtime.clone();
        let page = WebViewBuilder::new()
            .with_url(assets::page("editor/shell.html"))
            .with_bounds(Self::page_bounds(&window, true))
            .with_custom_protocol(assets::SCHEME.into(), move |_, request| {
                assets::serve(request, &pdfs)
            })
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
            .with_visible(false)
            // A click on a window in the background acts at once, as in other editors:
            // a tab, its close button or New should not need a second click.
            .with_accept_first_mouse(true)
            // Only the window page itself: any other navigation would drop the open document.
            .with_navigation_handler(|url| url.starts_with(&assets::page("editor/shell.html")))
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
            .build_as_child(window.as_ref())
            .map_err(|error| error.to_string())?;
        self.tabs.insert(
            id,
            Tab {
                window,
                frame,
                page,
                calls: HashMap::new(),
                next_call: 0,
                editor_ready: false,
                busy: false,
                document: DocumentState::default(),
                search: Arc::new(AtomicBool::new(false)),
                initial: None,
                reveal: false,
                opening: false,
                close_when_open: false,
                welcome: false,
                untitled: 0,
                reading: None,
                watch: None,
                external: "unchanged".into(),
                project: None,
                project_reads: 0,
                compile_waiting: false,
            },
        );
        Ok(id)
    }
    /// Places a requested document: a tab in the active window, else a new window.
    pub fn place(
        &mut self,
        target: &EventLoopWindowTarget<UserEvent>,
        placement: Placement,
        initial: Initial,
    ) -> Result<TabId, String> {
        let frame = self
            .active
            .and_then(|tab| self.tabs.get(&tab))
            .map(|tab| tab.frame)
            .filter(|_| placement != Placement::Window);
        match frame {
            Some(frame) => self.add_tab(frame, initial, placement == Placement::Background),
            None => self.create_window(target, initial),
        }
    }
    /// The window's content area, or the same size just left of it for a tab in the
    /// background. A hidden page is suspended by WebKit and takes most of a tenth of a
    /// second to wake; one moved out of view stays composited, so a switch is one frame.
    fn page_bounds(window: &Window, shown: bool) -> Rect {
        let size = window.inner_size().to_logical::<f64>(window.scale_factor());
        let x = if shown { 0.0 } else { -(size.width + 64.0) };
        Rect {
            position: LogicalPosition::new(x, 0.0).into(),
            size: LogicalSize::new(size.width, size.height).into(),
        }
    }
    pub fn layout(&self, frame: WindowId) {
        let Some(entry) = self.frames.get(&frame) else {
            return;
        };
        for id in entry.pages() {
            if let Some(tab) = self.tabs.get(&id) {
                let in_view = id == entry.shown || id == entry.active;
                let _ = tab.page.set_bounds(Self::page_bounds(&tab.window, in_view));
            }
        }
    }
    /// A transparent page still draws; the window shows it once it has. Only macOS can
    /// fade a page view; elsewhere the swap is immediate.
    fn set_opacity(page: &WebView, opaque: bool) {
        #[cfg(target_os = "macos")]
        {
            use wry::WebViewExtMacOS;
            page.webview().setAlphaValue(if opaque { 1.0 } else { 0.0 });
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (page, opaque);
    }
    /// On macOS a window waiting to appear is on screen but fully transparent, so its
    /// pages keep laying out and drawing frames; a hidden window would hold them back.
    /// Other platforms show the window at once until their hosts verify the same.
    fn set_window_shown(window: &Window, shown: bool) {
        #[cfg(target_os = "macos")]
        {
            use tao::platform::macos::WindowExtMacOS;
            // SAFETY: tao hands out its live NSWindow, adjusted on the main thread.
            let native = unsafe { &*(window.ns_window() as *const objc2_app_kit::NSWindow) };
            native.setAlphaValue(if shown { 1.0 } else { 0.0 });
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (window, shown);
    }
    /// The window's chosen tab has its document in place: once its background and fonts
    /// are ready and the page has drawn them, the window appears.
    pub fn reveal_when_drawn(&mut self, id: TabId) {
        let waiting = self
            .tabs
            .get(&id)
            .and_then(|tab| self.frames.get(&tab.frame));
        if waiting.is_none_or(|entry| entry.revealed || entry.active != id) {
            return;
        }
        self.call(id, "preparePresentation", vec![], |host, id, _| {
            host.shell(id, "revealWhenDrawn()");
        });
    }
    /// Shows a window that was waiting for its first tab to draw.
    pub fn reveal(&mut self, frame: WindowId) {
        let Some(entry) = self.frames.get_mut(&frame) else {
            return;
        };
        if std::mem::replace(&mut entry.revealed, true) {
            return;
        }
        if !self.options.background {
            Self::set_window_shown(&entry.window, true);
        }
        self.mark("revealed");
    }
    /// Brings a window to the front for the person using Lino; a background run leaves
    /// the active app alone.
    pub fn bring_forward(&self, window: &Window) {
        if !self.options.background {
            window.set_focus();
        }
    }
    /// Chooses `id` in its window and titles the window. A tab whose document is still on
    /// its way shows as chosen in the strip of the page in view and comes into view once
    /// its document is in place (`first_document_attached`); any other comes into view now.
    pub fn select_tab(&mut self, id: TabId) {
        let Some(frame) = self.tabs.get(&id).map(|tab| tab.frame) else {
            return;
        };
        let Some(entry) = self.frames.get_mut(&frame) else {
            return;
        };
        let previous = std::mem::replace(&mut entry.active, id);
        let shown = entry.shown;
        self.active = Some(id);
        self.fit_menus();
        if previous == id {
            return self.push_tabs(frame);
        }
        self.mark("tab-select");
        // A tab chosen a moment ago that has not painted yet goes back out of view.
        if previous != shown {
            if let Some(tab) = self.tabs.get(&previous) {
                Self::set_opacity(&tab.page, true);
                let _ = tab.page.set_bounds(Self::page_bounds(&tab.window, false));
                self.shell_update(previous, json!({ "activeTab": id }));
            }
        }
        if id != shown && self.tabs.get(&id).is_some_and(|tab| tab.reveal) {
            return self.push_tabs(frame);
        }
        self.bring_into_view(id);
    }
    /// Brings the window's chosen tab `id` into view. Its page comes in transparent and up
    /// to date; `tab_painted` swaps it in once it has drawn, so neither a page that never
    /// drew nor the window background shows in between.
    pub(crate) fn bring_into_view(&mut self, id: TabId) {
        let Some(frame) = self.tabs.get(&id).map(|tab| tab.frame) else {
            return;
        };
        let Some((shown, retiring)) = self
            .frames
            .get(&frame)
            .filter(|entry| entry.active == id)
            .map(|entry| (entry.shown, entry.retiring.is_some()))
        else {
            return;
        };
        // Pages out of view miss strip and sidebar changes; bring this one up to date
        // first. Scripts reach the page in order, so it draws current.
        self.shell_update(
            id,
            json!({
                "tabs": self.tab_strip(frame),
                "tab": id,
                "activeTab": id,
                "chosenTab": id,
                "presentation": self.presentation,
                "sidebarView": self.frames.get(&frame).map(|entry| &entry.sidebar_view),
            }),
        );
        self.title_frame(frame);
        if id == shown {
            return self.focus_editor(id);
        }
        let Some(tab) = self.tabs.get(&id) else {
            return;
        };
        // The window's first tab has nothing to cover it, so it shows at once.
        let covered = cfg!(target_os = "macos") && (retiring || self.tabs.contains_key(&shown));
        Self::set_opacity(&tab.page, !covered);
        let _ = tab.page.set_bounds(Self::page_bounds(&tab.window, true));
        let _ = tab.page.set_visible(true);
        if covered {
            // A page that never reports still comes into view.
            let proxy = self.proxy.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(300));
                let _ = proxy.send_event(UserEvent::TabPainted(id));
            });
        } else {
            self.tab_painted(id);
        }
    }
    /// The chosen tab has drawn: it becomes opaque and the tab it replaces moves out of
    /// view, in one step.
    pub fn tab_painted(&mut self, id: TabId) {
        let Some(frame) = self.tabs.get(&id).map(|tab| tab.frame) else {
            return;
        };
        let Some(entry) = self.frames.get_mut(&frame) else {
            return;
        };
        if entry.active != id || entry.shown == id {
            return;
        }
        let previous = std::mem::replace(&mut entry.shown, id);
        let retiring = entry.retiring.take();
        if let Some(tab) = self.tabs.get(&id) {
            Self::set_opacity(&tab.page, true);
        }
        drop(retiring);
        if let Some(tab) = self.tabs.get(&previous) {
            let _ = tab.page.set_bounds(Self::page_bounds(&tab.window, false));
            // It pauses its animations while in the background.
            self.shell_update(previous, json!({ "activeTab": id }));
        }
        self.mark("tab-painted");
        self.focus_editor(id);
    }
    /// The next (or previous) tab in the active window, wrapping around.
    pub fn cycle_tab(&mut self, forward: bool) {
        let Some(entry) = self
            .active
            .and_then(|tab| self.tabs.get(&tab))
            .and_then(|tab| self.frames.get(&tab.frame))
        else {
            return;
        };
        let count = entry.tabs.len();
        let Some(index) = entry.tabs.iter().position(|tab| *tab == entry.active) else {
            return;
        };
        let next = entry.tabs[(index + if forward { 1 } else { count - 1 }) % count];
        self.select_tab(next);
    }
    /// What a tab is called: its file's name, or "Untitled", "Untitled 2", … by the
    /// number its untitled document took.
    pub fn tab_label(&self, tab: &Tab) -> String {
        if let Some(label) = &tab.document.label {
            return label.clone();
        }
        let untitled = self.text("document.untitled", "Untitled", &[]);
        match tab.untitled {
            0 | 1 => untitled,
            number => format!("{untitled} {number}"),
        }
    }
    /// The lowest number no open untitled document goes by, as macOS document apps count.
    pub fn next_untitled(&self) -> u32 {
        (1..)
            .find(|number| {
                !self
                    .tabs
                    .values()
                    .any(|tab| tab.untitled == *number && tab.document.label.is_none())
            })
            .unwrap_or(1)
    }
    fn tab_strip(&self, frame: WindowId) -> Value {
        let tabs = self
            .frames
            .get(&frame)
            .map(|entry| entry.tabs.as_slice())
            .unwrap_or_default();
        Value::Array(
            tabs.iter()
                .filter_map(|id| {
                    let tab = self.tabs.get(id)?;
                    Some(json!({
                        "id": id,
                        "label": self.tab_label(tab),
                        "dirty": tab.document.dirty,
                    }))
                })
                .collect(),
        )
    }
    fn title_frame(&self, frame: WindowId) {
        let Some(entry) = self.frames.get(&frame) else {
            return;
        };
        if let Some(active) = self.tabs.get(&entry.active) {
            entry.window.set_title(&self.tab_label(active));
        }
    }
    /// Sends the tab strip to the page in view and to the chosen tab's page coming into
    /// view, and titles the window. Pages out of view catch up when shown, so the cost does
    /// not grow with the number of tabs. A chosen tab still opening shows as chosen in the
    /// strip of the page in view.
    pub fn push_tabs(&self, frame: WindowId) {
        let Some(entry) = self.frames.get(&frame) else {
            return;
        };
        let (shown, active) = (entry.shown, entry.active);
        let coming = Some(active)
            .filter(|id| *id != shown && self.tabs.get(id).is_some_and(|tab| !tab.reveal));
        let strip = self.tab_strip(frame);
        for page in std::iter::once(shown).chain(coming) {
            if !self.tabs.contains_key(&page) {
                continue;
            }
            self.shell_update(
                page,
                json!({ "tabs": strip, "tab": page, "activeTab": page, "chosenTab": active }),
            );
        }
        self.title_frame(frame);
    }
    /// Drops a tab and its page. A window without tabs closes; with no windows left the
    /// app quits, except on macOS.
    pub fn remove_tab(&mut self, id: TabId) {
        let Some(tab) = self.tabs.remove(&id) else {
            return;
        };
        let frame = tab.frame;
        if tab.reading.is_some() {
            self.end_reading(id);
        }
        // A PDF its Papers page was reading for its identifier.
        if let Ok(mut files) = self.pdfs.lock() {
            files.remove(&format!("identify/{id}.pdf"));
        }
        self.release_builds();
        let mut next = None;
        if let Some(entry) = self.frames.get_mut(&frame) {
            // The tab in view stays drawn until the next one has painted over it.
            if entry.shown == id && entry.tabs.len() > 1 {
                entry.retiring = Some(tab.page);
            } else {
                drop(tab);
            }
            let index = entry.tabs.iter().position(|tab| *tab == id);
            entry.tabs.retain(|tab| *tab != id);
            if entry.active == id {
                // The neighbour that took its place, else the one before it.
                next = index.and_then(|index| {
                    entry
                        .tabs
                        .get(index.min(entry.tabs.len().saturating_sub(1)))
                        .copied()
                });
            }
            if entry.tabs.is_empty() {
                if let Some(folder) = &entry.folder {
                    folder.unwatch();
                }
                // Pages go before the window they live in.
                entry.retiring = None;
                if let Some(spare) = entry.spare.take() {
                    self.tabs.remove(&spare);
                }
                self.frames.remove(&frame);
                self.closing.remove(&frame);
            }
        }
        if let Some(next) = next {
            self.select_tab(next);
        } else if self.frames.contains_key(&frame) {
            self.push_tabs(frame);
        }
        if self.active == Some(id) {
            self.active = self.frames.values().next().map(|frame| frame.active);
            self.fit_menus();
        }
        if self.quitting {
            self.quit_next();
        } else if self.closing.contains(&frame) {
            self.close_frame(frame);
        } else if self.frames.is_empty() && !cfg!(target_os = "macos") {
            self.exit = true;
        }
    }
    /// Closes every tab of a window in turn, asking about each unsaved one.
    pub fn close_frame(&mut self, frame: WindowId) {
        let Some(tab) = self.frames.get(&frame).map(|frame| frame.active) else {
            return;
        };
        // Elsewhere than macOS, closing the last window quits. Each closed tab calls this
        // again, so only the first call, with every tab still open, takes note.
        if !cfg!(target_os = "macos") && self.frames.len() == 1 && !self.closing.contains(&frame) {
            self.remember_open_files();
        }
        self.closing.insert(frame);
        self.close_tab(tab);
    }

    // MARK: Page calls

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

    // MARK: Preferences and presentation

    /// Native window colours, the menu check and everything the page draws from preferences.
    pub fn apply_preferences(&self, id: TabId) {
        let Some(doc) = self.tabs.get(&id) else {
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
        #[cfg(target_os = "macos")]
        {
            use tao::platform::macos::WindowExtMacOS;
            doc.window.set_traffic_light_inset(traffic_lights(values));
        }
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
    pub fn set_preferences(&mut self, origin: TabId, values: EditorPreferences) {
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
                // Menu checkmarks follow a change made in Settings.
                let values = &self.preferences.values;
                self.menus
                    .compact
                    .set_checked(values.interface_density == "compact");
                self.menus.word_count.set_checked(values.show_word_count);
                for id in self.tabs.keys().copied().collect::<Vec<_>>() {
                    self.apply_preferences(id);
                    if self.tabs[&id].editor_ready {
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
    fn shell_message(&mut self, id: TabId, message: &Value) {
        match message["kind"].as_str().unwrap_or_default() {
            "ready" => {
                self.mark("shell-ready");
                self.apply_preferences(id);
                self.push_folders(id);
                self.shell_update(id, json!({ "presentation": self.presentation }));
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
            "open-note" => self.toggle_note(id),
            "note-shown" => self.note_visibility(id, message["shown"] == json!(true)),
            kind if kind.starts_with("paper-") => {
                self.paper_message(id, kind, message);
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
                    // My Library's file.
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
            "open-entry" => self.open_entry(id, message["path"].as_str().unwrap_or_default()),
            "list" => self.list(id, message["path"].as_str().unwrap_or_default()),
            kind if kind.starts_with("entry-") => self.entry_message(id, kind, message),
            "welcome" => self.welcome_message(id, message),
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
            "get-tex" => crate::latex::open_tex_download(),
            // The source changed in the editor; the project's structure may have too.
            "latex-project" => self.read_project(id),
            "choose-main" => {
                self.choose_main(id, message["path"].as_str(), message["entry"].as_str())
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
            "library" => match message["action"].as_str() {
                Some("change") => self.change_library(id),
                Some("reveal") => self.reveal_library(),
                _ => self.my_library(Some(id)),
            },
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

    // MARK: Menus

    /// Menus are built in the interface language, so a language change rebuilds them.
    pub fn rebuild_menus(&mut self) {
        let values = &self.preferences.values;
        match menus::build(
            values.interface_density == "compact",
            values.show_word_count,
            &locale(values),
        ) {
            Ok(menus) => {
                #[cfg(target_os = "macos")]
                menus.bar.init_for_nsapp();
                #[cfg(target_os = "windows")]
                for frame in self.frames.values() {
                    use tao::platform::windows::WindowExtWindows;
                    // SAFETY: the handle belongs to a live window of this process.
                    let _ = unsafe { menus.bar.init_for_hwnd(frame.window.hwnd() as _) };
                }
                self.menus = menus;
                self.fit_menus();
                self.refresh_recent();
            }
            Err(error) => eprintln!("menus: {error}"),
        }
    }
    /// Open Recent and the Dock menu list the files opened most recently.
    pub fn refresh_recent(&self) {
        if let Ok(snapshot) = self.runtime.navigation() {
            self.menus.set_recent(&snapshot.recent);
        }
    }
    /// The menu bar serves the active tab, so it follows that tab's kind of document. A
    /// LaTeX tab shown becomes the one a bibliography cites into.
    pub fn fit_menus(&mut self) {
        let tab = self.active.and_then(|id| self.tabs.get(&id));
        let document = tab.map(|doc| &doc.document);
        let tools = match document {
            // A note beside the PDF takes the Markdown tools while it is in view.
            _ if tab.is_some_and(|tab| tab.reading.is_some())
                && !self.active.is_some_and(|id| self.note_shown(id)) =>
            {
                menus::Tools::Reading
            }
            Some(document) if document.latex => menus::Tools::Latex,
            Some(document) if document.bibliography => menus::Tools::Bibliography,
            _ => menus::Tools::Markdown,
        };
        if tools == menus::Tools::Latex {
            self.latex_recent = self.active;
        }
        self.menus.fit(tools);
    }
    pub fn text(&self, key: &str, fallback: &str, arguments: &[&str]) -> String {
        crate::i18n::t(&locale(&self.preferences.values), key, fallback, arguments)
    }

    pub fn menu(&mut self, origin: Option<TabId>, menu: &str) {
        let target = origin.or(self.active);
        match menu {
            "quit" => self.quit_all(),
            "new" => self.pending.push((Placement::Tab, Initial::New)),
            "new-window" => self.pending.push((Placement::Window, Initial::New)),
            "welcome" => self.open_welcome(target),
            "next-tab" => self.cycle_tab(true),
            "previous-tab" => self.cycle_tab(false),
            "open" => {
                if let Some(path) = rfd::FileDialog::new()
                    .add_filter(
                        "Documents",
                        &["md", "markdown", "mdown", "mkd", "txt", "tex", "bib", "pdf"],
                    )
                    .pick_file()
                {
                    self.open_chosen(target, path);
                }
            }
            "restore-draft" => self.restore_drafts(),
            "my-library" => self.my_library(target),
            "clear-recent" => {
                if let Err(error) = self.runtime.clear_navigation_recent() {
                    eprintln!("recent: {}", error.message);
                }
                self.refresh_recent();
            }
            recent if self.menus.recent_path(recent).is_some() => {
                if let Some(path) = self.menus.recent_path(recent) {
                    self.open_chosen(target, PathBuf::from(path));
                }
            }
            _ => {}
        }
        let Some(id) = target.filter(|id| self.tabs.contains_key(id)) else {
            return;
        };
        // A tab chosen while its document is still on its way has nothing to act on yet;
        // Close waits for the document (see `close_tab`).
        if self.tabs[&id].opening && menu != "close" {
            return;
        }
        if self.reading_menu(id, menu) {
            return;
        }
        // Editor commands go through the page, which leaves a focused text field alone.
        if let Some(command) = menu.strip_prefix(menus::EDITOR_PREFIX) {
            return self.shell(id, &format!("menuCommand({})", script_string(command)));
        }
        match menu {
            "open-folder" => self.choose_folder(id),
            "save" => self.save_command(id, false),
            "save-as" => self.save_command(id, true),
            "close" => self.close_tab(id),
            "reload" => self.reload(id),
            "export-html" => self.export(id, crate::export::Format::Html),
            // A LaTeX document's PDF is its compiled output.
            "export-pdf" if self.tabs[&id].document.latex => self.save_pdf(id),
            "export-pdf" => self.export(id, crate::export::Format::Pdf),
            "compile" => self.compile(id),
            "print" => self.export(id, crate::export::Format::Print),
            "quick-open" | "command-palette" | "settings" | "toggle-sidebar" | "show-files"
            | "show-outline" | "show-papers" => {
                self.shell(id, &format!("command({})", script_string(menu)));
            }
            "word-count" => {
                let mut values = self.preferences.values.clone();
                values.show_word_count = self.menus.word_count.is_checked();
                self.set_preferences(id, values);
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

    fn verify_report(&mut self, id: TabId, message: &Value) {
        let mut passed: Vec<Value> = message["passed"].as_array().cloned().unwrap_or_default();
        let mut failed: Vec<Value> = message["failed"].as_array().cloned().unwrap_or_default();
        if message["suite"] == json!("reading") {
            let path = self.tabs.get(&id).and_then(|tab| tab.reading.clone());
            let served = self
                .pdfs
                .lock()
                .ok()
                .and_then(|files| files.get(&crate::reading::served(id)).cloned());
            let (state, problem) = path
                .as_deref()
                .map(lino_runtime::reading::load_reading_state)
                .unwrap_or_default();
            let page = message["page"].as_u64().unwrap_or_default() as u32;
            let mut check = |name: &str, ok: bool| {
                if ok {
                    passed.push(json!(name))
                } else {
                    failed.push(json!(name))
                }
            };
            // The note beside the PDF is in view at the end of both runs: the menus are
            // the note's, while the tab still carries the PDF's name.
            check(
                "menus-follow-the-note-beside",
                self.note_shown(id) && !self.menus.reading_tools(),
            );
            check(
                "tab-keeps-the-pdf-name",
                self.tabs
                    .get(&id)
                    .and_then(|tab| tab.document.label.as_deref())
                    .is_some_and(|label| label.ends_with(".pdf")),
            );
            // The added paper is in My Library's file under a key of its own, after the
            // entry that had its key, which is left as it was.
            let library = self
                .runtime
                .library_file()
                .and_then(|library| std::fs::read_to_string(library).ok())
                .unwrap_or_default();
            check(
                "paper-is-added-to-my-library",
                library.contains("@book{test2024,\n  author = {Other, Author},")
                    && library.matches("@article{test2024b,").count() == 1
                    && library.contains("10.5555/lino.reading.2024"),
            );
            check(
                "pdf-is-unchanged",
                path.as_ref()
                    .and_then(|path| std::fs::read(path).ok())
                    .zip(served)
                    .is_some_and(|(now, opened)| now == *opened),
            );
            check(
                "place-and-bookmark-are-kept-beside-the-pdf",
                problem.is_none()
                    && state.position.is_some_and(|position| position.page == page)
                    && state.bookmarks.len() == 1
                    && state.bookmarks[0].page == page
                    && state.bookmarks[0].label == "Method",
            );
            check(
                "highlight-is-kept-beside-the-pdf",
                state.highlights.len() == 1
                    && state.highlights[0].page == page
                    && !state.highlights[0].text.trim().is_empty(),
            );
            if message["resumed"] != json!(true) {
                let note = path
                    .as_deref()
                    .and_then(lino_runtime::reading::note_file)
                    .unwrap_or_default();
                let file = |path: &std::path::Path, stem: bool| {
                    let name = if stem {
                        path.file_stem()
                    } else {
                        path.file_name()
                    };
                    name.map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_default()
                };
                let pdf = path.clone().unwrap_or_default();
                let heading = format!("# {}\n", file(&pdf, true));
                let link = format!("{}#page={page}))\n", file(&pdf, false).replace(' ', "%20"));
                let quotes =
                    |text: &str| text.lines().filter(|line| line.starts_with("> ")).count();
                let saved = std::fs::read_to_string(&note).unwrap_or_default();
                // The first quote went to the closed note's file; the second, with the
                // note open, into its editor as an unsaved edit.
                check(
                    "note-is-made-beside-the-pdf-with-the-quote",
                    saved.starts_with(&heading) && saved.contains(&link) && quotes(&saved) == 1,
                );
                let open = self
                    .open_tab_of(&note)
                    .and_then(|tab| self.tabs.get(&tab))
                    .is_some_and(|tab| tab.document.dirty);
                let edited = self.runtime.bibliography_text(&note).unwrap_or_default();
                check(
                    "open-note-holds-the-second-quote-unsaved",
                    open && quotes(&edited) == 2,
                );
            } else {
                // The Papers page: the preprint it read is remembered in the data folder,
                // nothing new is beside it, and its row opened it in a reading tab.
                let preprint = path
                    .as_deref()
                    .and_then(std::path::Path::parent)
                    .map(|folder| folder.join("Preprints").join("preprint.pdf"))
                    .unwrap_or_default();
                self.runtime.keep_papers();
                let cache =
                    std::fs::read_to_string(self.data.join("papers.json")).unwrap_or_default();
                check(
                    "identified-pdfs-are-remembered-in-the-data-folder",
                    cache.contains("preprint.pdf")
                        && cache.contains("arXiv:2101.00001")
                        && cache.contains("10.5555/lino.reading.2024"),
                );
                let beside = std::fs::read_dir(preprint.parent().unwrap_or(&preprint))
                    .map(|entries| entries.count())
                    .unwrap_or_default();
                check("nothing-is-written-beside-an-identified-pdf", beside == 1);
                check(
                    "papers-row-opens-a-reading-tab",
                    self.reading_tab_of(&preprint).is_some(),
                );
            }
            println!("{}", json!({ "passed": passed, "failed": failed }));
            std::process::exit(if failed.is_empty() { 0 } else { 1 });
        }
        if message["suite"] == json!("bibliography") {
            let root = self.root(id).map(PathBuf::from).unwrap_or_default();
            let saved = std::fs::read_to_string(root.join("refs.bib")).unwrap_or_default();
            // Cite brought the LaTeX tab forward and wrote in it.
            let cited = self
                .active
                .and_then(|active| self.tabs.get(&active))
                .is_some_and(|doc| doc.document.latex && doc.document.dirty);
            let latex_menus = self.menus.latex_tools();
            // The entry, with its @string, went to the paper's open paper.bib as an edit.
            let paper_bib = root.join("paper.bib");
            let brought = self
                .open_tab_of(&paper_bib)
                .and_then(|tab| self.tabs.get(&tab))
                .is_some_and(|doc| doc.document.dirty)
                && self
                    .runtime
                    .bibliography_text(&paper_bib)
                    .is_ok_and(|text| {
                        text.contains("@string{tugboat") && text.contains("@article{lamport1986,")
                    })
                && !std::fs::read_to_string(&paper_bib)
                    .unwrap_or_default()
                    .contains("lamport1986");
            self.select_tab(id);
            let mut check = |name: &str, ok: bool| {
                if ok {
                    passed.push(json!(name))
                } else {
                    failed.push(json!(name))
                }
            };
            check(
                "saved-bibliography-has-the-edits",
                [
                    "@article{example2020,",
                    "journal = {Journal of Tests}",
                    "@book{new2024,",
                    "@misc{typed,",
                ]
                .iter()
                .all(|text| saved.contains(text))
                    && !saved.contains("new2024b"),
            );
            check("cite-writes-in-the-latex-document", cited);
            check("cite-brings-the-entry-to-the-papers-bib", brought);
            check("menus-follow-the-latex-tab", latex_menus);
            check(
                "menus-offer-bibliography-tools",
                self.menus.bibliography_tools(),
            );
            println!("{}", json!({ "passed": passed, "failed": failed }));
            std::process::exit(if failed.is_empty() { 0 } else { 1 });
        }
        if message["suite"] == json!("latex") || message["suite"] == json!("latex-project") {
            let root = self.root(id).map(PathBuf::from).unwrap_or_default();
            let mut check = |name: &str, ok: bool| {
                if ok {
                    passed.push(json!(name))
                } else {
                    failed.push(json!(name))
                }
            };
            // A project's PDF takes its main file's name.
            let saved = if message["suite"] == json!("latex") {
                "Paper.pdf"
            } else {
                "thesis.pdf"
            };
            check(
                "saved-pdf-is-a-pdf",
                std::fs::read(root.join(saved))
                    .unwrap_or_default()
                    .starts_with(b"%PDF-"),
            );
            check("menus-offer-latex-tools", self.menus.latex_tools());
            println!("{}", json!({ "passed": passed, "failed": failed }));
            std::process::exit(if failed.is_empty() { 0 } else { 1 });
        }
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
            String::from_utf8_lossy(&exported("Writing.html")).contains("<html"),
        );
        check(
            "pdf-export-is-a-pdf",
            exported("Writing.pdf").starts_with(b"%PDF-"),
        );
        check(
            "new-document-opens-in-a-tab",
            self.frames.len() == 1 && self.frames.values().all(|frame| frame.tabs.len() == 2),
        );
        check("menus-offer-markdown-tools", !self.menus.latex_tools());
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
