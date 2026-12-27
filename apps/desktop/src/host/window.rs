//! Windows and their pages: creating a window and a tab's page, keeping a spare page
//! ready, laying pages out and revealing a window once its page has drawn.
use super::{
    locale, script_string, DocumentState, Frame, Host, Initial, Placement, Tab, TabId, GENERATION,
};
use crate::{assets, theme, UserEvent};
use lino_runtime::workspace::WorkspaceRuntime;
use serde_json::Value;
use std::{
    collections::HashMap,
    rc::Rc,
    sync::{atomic::AtomicBool, Arc, Mutex},
};
use tao::{
    dpi::{LogicalPosition, LogicalSize},
    event_loop::EventLoopWindowTarget,
    window::{Window, WindowBuilder, WindowId},
};
use wry::{DragDropEvent, Rect, WebView, WebViewBuilder};

fn page_script(
    locale: &str,
    background: &str,
    text: &str,
    dark: bool,
    shortcuts: &[String],
) -> String {
    format!(
        r#"window.__linoViewGeneration = {GENERATION};
window.__linoLocale = {locale};
window.__linoShortcuts = {shortcuts};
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
        shortcuts = serde_json::to_string(shortcuts).unwrap_or_else(|_| "[]".into()),
    )
}

impl Host {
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
                .with_traffic_light_inset(super::traffic_lights(&self.preferences.values))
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
        let coming = match &initial {
            Initial::Open(path) => Some(path.clone()),
            _ => None,
        };
        let untitled = match &initial {
            Initial::Open(_) | Initial::Library { .. } => 0,
            Initial::New | Initial::Welcome | Initial::Restore(_) => self.next_untitled(),
        };
        let ready = match self.tabs.get_mut(&id) {
            Some(tab) => {
                tab.coming = coming;
                tab.untitled = untitled;
                tab.library = matches!(initial, Initial::Library { .. });
                tab.initial = Some(initial);
                tab.reveal = !first && !background;
                tab.opening = true;
                // A hidden page is suspended and never draws, and a reading tab comes into
                // view only once its PDF has drawn; out of view it draws as a background
                // tab does. macOS keeps drawing a hidden page.
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = tab.page.set_bounds(Self::page_bounds(&tab.window, false));
                    let _ = tab.page.set_visible(true);
                }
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
            || self.library_frame(frame)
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
                // Elsewhere the menus take their shortcuts before the page sees them.
                &if cfg!(target_os = "linux") {
                    self.menus.shortcut_names()
                } else {
                    Vec::new()
                },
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
        #[cfg(target_os = "macos")]
        if self.options.verifying || self.options.snapshot.is_some() {
            Self::ignore_occlusion(&page);
        }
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
                coming: None,
                untitled: 0,
                reading: None,
                library: false,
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
        // The Library window holds no documents: they open where documents are.
        let from_library = frame.is_some_and(|frame| self.library_frame(frame));
        let frame = if from_library {
            self.document_frame()
        } else {
            frame
        };
        match frame {
            Some(frame) => {
                let added = self.add_tab(frame, initial, placement == Placement::Background);
                if let Some(entry) = self.frames.get(&frame).filter(|_| from_library) {
                    self.bring_forward(&entry.window);
                }
                added
            }
            None => self.create_window(target, initial),
        }
    }
    /// The window's content area, or the same size just left of it for a tab in the
    /// background. A hidden page is suspended by WebKit and takes most of a tenth of a
    /// second to wake; one moved out of view stays composited, so a switch is one frame.
    pub(super) fn page_bounds(window: &Window, shown: bool) -> Rect {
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
                // A chosen tab still waiting for its document stays out of view, as
                // `select_tab` leaves it, so a resize does not lay it over the shown one.
                let in_view = id == entry.shown || (id == entry.active && !tab.reveal);
                let _ = tab.page.set_bounds(Self::page_bounds(&tab.window, in_view));
            }
        }
    }
    /// A transparent page still draws; the window shows it once it has. Only macOS can
    /// fade a page view; elsewhere the swap is immediate.
    pub(super) fn set_opacity(page: &WebView, opaque: bool) {
        #[cfg(target_os = "macos")]
        {
            use wry::WebViewExtMacOS;
            page.webview().setAlphaValue(if opaque { 1.0 } else { 0.0 });
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (page, opaque);
    }
    /// An automated run's window is fully transparent, and may also sit behind other
    /// windows or a locked screen; macOS reports such a window as occluded, and WebKit
    /// then treats its pages as hidden: no animation frames, so no PDF drawing and no
    /// IntersectionObserver callbacks, and timers throttled more the longer the page stays
    /// hidden, until a smoke suite's waits stretch to seconds each and the run seems to
    /// hang. Its pages keep drawing whatever covers the window.
    #[cfg(target_os = "macos")]
    fn ignore_occlusion(page: &WebView) {
        use objc2::runtime::NSObjectProtocol;
        use wry::WebViewExtMacOS;
        let view = page.webview();
        // A private WebKit setting (since macOS 10.13), left alone where it is gone.
        if view.respondsToSelector(objc2::sel!(_setWindowOcclusionDetectionEnabled:)) {
            // SAFETY: the selector exists, takes a BOOL and returns nothing.
            unsafe {
                let _: () = objc2::msg_send![&*view, _setWindowOcclusionDetectionEnabled: false];
            }
        }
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
}
