//! The application: shared services, windows of tabs, menus and message routing.
//! Each tab is one page holding one document; a window shows one of its tabs at a time.
use crate::{assets, menus, UserEvent};
use lino_protocol::{EditorPreferences, PreferenceSnapshot};
use lino_runtime::{workspace::WorkspaceRuntime, DocumentRuntime, DocumentWatch};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    rc::Rc,
    sync::{atomic::AtomicBool, Arc},
    time::Instant,
};
use tao::{
    event_loop::EventLoopProxy,
    window::{Theme, Window, WindowId},
};
use wry::WebView;

mod menu_commands;
mod messages;
mod preferences;
mod tabs;
mod window;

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
    /// The folder's papers, at one of their views (see library_tab.rs).
    Library(String),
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
    /// A plain text or code file, which takes none of the Markdown tools.
    pub text: bool,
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
    /// The sidebar's open folders, closed sections and scroll position, shared by the
    /// window's tabs so opening or switching tabs keeps the sidebar where it was.
    pub sidebar_view: Value,
    /// The last Find in Folder search and its matches, shared the same way.
    pub sidebar_search: Value,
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
    /// The file on its way into the tab, which goes by its name from the start: the
    /// document says what it is called only once it is in place.
    pub coming: Option<PathBuf>,
    /// The number an untitled document goes by ("Untitled 2"), taken when its tab is asked
    /// for and kept until it has a file; 0 for a spare page and for a file.
    pub untitled: u32,
    /// The PDF this tab reads. A reading tab has no editor document.
    pub reading: Option<PathBuf>,
    /// The Papers tab, which never holds a document.
    pub library: bool,
    /// The collection open in it, which dropped PDFs go into.
    pub collection: Option<u32>,
    /// The picture this tab shows, watched for changes; there is no document either.
    pub picture: Option<PathBuf>,
    pub picture_watch: Option<DocumentWatch>,
    /// Counts reads of the picture, so only the latest one is shown.
    pub picture_reads: u64,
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
    /// Links between source and PDF for a PDF an earlier run of Lino left, until a
    /// compile here replaces it.
    pub recalled: Option<lino_runtime::PdfPositions>,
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
    /// `--data-dir`: everything Lino keeps stays in that folder, the library too.
    pub isolated: bool,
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
    /// The paper (LaTeX) or note (Markdown) last shown, in any window: a bibliography's
    /// Cite writes there.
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
    /// A note opened from the Review page: its review starts once it opens.
    pub review_arrival: Option<PathBuf>,
    pub print_requests: Vec<crate::print::PrintRequest>,
    /// Reading state writes beside PDFs, one at a time, latest first.
    pub reading_writes: crate::reading::ReadingWrites,
    pub next_reading_write: u64,
    pub paper_lists: crate::library::PaperLists,
    /// The page a link asked a PDF to open at, until its reading tab has begun.
    pub reading_jumps: HashMap<PathBuf, u32>,
    /// Reading tabs whose note is attached but put away; and those attaching one.
    pub notes_hidden: HashSet<TabId>,
    pub notes_attaching: HashSet<TabId>,
    pub quitting: bool,
    pub exit: bool,
    pub updates: crate::updates::Updates,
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
fn traffic_lights(values: &EditorPreferences) -> tao::dpi::LogicalPosition<f64> {
    let compact = values.interface_density == "compact";
    tao::dpi::LogicalPosition::new(16.0, if compact { 17.0 } else { 21.0 })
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
}
