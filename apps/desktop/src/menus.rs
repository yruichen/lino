//! The application menu bar, in the interface language. Items carry stable ids; the
//! event loop maps them to actions.
use crate::i18n::t;
#[cfg(target_os = "macos")]
use muda::AboutMetadata;
use muda::{
    accelerator::{Accelerator, Code, Modifiers},
    CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu,
};

pub struct Menus {
    // macOS and Windows attach the bar to the app and window; Linux does not attach it yet.
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    pub bar: Menu,
    pub compact: CheckMenuItem,
    /// Items that belong to one kind of document; the active tab's kind enables them.
    compile: MenuItem,
    markdown: Vec<MenuItem>,
    export_pdf: MenuItem,
    export_pdf_labels: [String; 2],
}

impl Menus {
    /// Fits the menus to the active document: LaTeX compiles and saves its PDF;
    /// Markdown switches source mode and exports.
    pub fn fit(&self, latex: bool) {
        self.compile.set_enabled(latex);
        for item in &self.markdown {
            item.set_enabled(!latex);
        }
        self.export_pdf
            .set_text(&self.export_pdf_labels[usize::from(latex)]);
    }
    /// Whether the menus are fitted to a LaTeX document.
    pub fn latex_tools(&self) -> bool {
        self.compile.is_enabled() && self.markdown.iter().all(|item| !item.is_enabled())
    }
}

fn primary() -> Modifiers {
    if cfg!(target_os = "macos") {
        Modifiers::META
    } else {
        Modifiers::CONTROL
    }
}
fn key(shift: bool, code: Code) -> Option<Accelerator> {
    let modifiers = if shift {
        primary() | Modifiers::SHIFT
    } else {
        primary()
    };
    Some(Accelerator::new(modifiers, code))
}
/// The primary modifier with Option (Alt).
fn alt_key(code: Code) -> Option<Accelerator> {
    Some(Accelerator::new(primary() | Modifiers::ALT, code))
}

pub fn build(compact: bool, locale: &str) -> muda::Result<Menus> {
    let l = |key: &str, fallback: &str| t(locale, key, fallback, &[]);
    let item = |id: &str, key: &str, fallback: &str, accelerator: Option<Accelerator>| {
        MenuItem::with_id(id, l(key, fallback), true, accelerator)
    };
    let bar = Menu::new();
    let separator = PredefinedMenuItem::separator;
    let quit = item("quit", "menu.quit", "Quit Lino", key(false, Code::KeyQ));
    let settings = item(
        "settings",
        "menu.settings",
        "Settings…",
        key(false, Code::Comma),
    );
    #[cfg(target_os = "macos")]
    bar.append(&Submenu::with_items(
        "Lino",
        true,
        &[
            &PredefinedMenuItem::about(
                Some(&l("menu.about", "About Lino")),
                Some(AboutMetadata {
                    name: Some("Lino".into()),
                    version: Some(env!("CARGO_PKG_VERSION").into()),
                    ..Default::default()
                }),
            ),
            &separator(),
            &settings,
            &separator(),
            &PredefinedMenuItem::services(Some(&l("menu.services", "Services"))),
            &separator(),
            &PredefinedMenuItem::hide(Some(&l("menu.hide", "Hide Lino"))),
            &PredefinedMenuItem::hide_others(Some(&l("menu.hideOthers", "Hide Others"))),
            &PredefinedMenuItem::show_all(Some(&l("menu.showAll", "Show All"))),
            &separator(),
            &quit,
        ],
    )?)?;
    // ⌘B compiles in the page, where Markdown keeps it for bold.
    let compile = item("compile", "latex.compile", "Compile LaTeX", None);
    let export_html = item("export-html", "export.html", "Export HTML…", None);
    let export_pdf_labels = [l("export.pdf", "Export PDF…"), "Save PDF…".to_owned()];
    let export_pdf = item("export-pdf", "export.pdf", "Export PDF…", None);
    let toggle_source = item(
        "toggle-source",
        "menu.toggleSource",
        "Toggle Source Mode",
        key(false, Code::Slash),
    );
    let file = Submenu::with_items(
        l("menu.file", "File"),
        true,
        &[
            &item("new", "menu.new", "New", key(false, Code::KeyN)),
            &item(
                "new-window",
                "menu.newWindow",
                "New Window",
                alt_key(Code::KeyN),
            ),
            &item("open", "menu.open", "Open…", key(false, Code::KeyO)),
            &item(
                "open-folder",
                "workspace.openFolder",
                "Open Folder…",
                key(true, Code::KeyO),
            ),
            &item(
                "quick-open",
                "workspace.quick",
                "Quick Open",
                key(false, Code::KeyP),
            ),
            &separator(),
            &item("save", "menu.save", "Save", key(false, Code::KeyS)),
            &item("save-as", "menu.saveAs", "Save As…", key(true, Code::KeyS)),
            &item("reload", "menu.reload", "Reload File…", None),
            &item(
                "restore-draft",
                "menu.recovery",
                "Recover Unsaved Documents…",
                None,
            ),
            &separator(),
            &compile,
            &export_html,
            &export_pdf,
            &item("print", "export.print", "Print…", alt_key(Code::KeyP)),
            &separator(),
            &item("close", "menu.close", "Close", key(false, Code::KeyW)),
        ],
    )?;
    #[cfg(not(target_os = "macos"))]
    file.append_items(&[&separator(), &settings, &separator(), &quit])?;
    bar.append(&file)?;
    bar.append(&Submenu::with_items(
        l("menu.edit", "Edit"),
        true,
        &[
            // Undo belongs to the editor's own history, not the web view's.
            &item("undo", "menu.undo", "Undo", key(false, Code::KeyZ)),
            &item("redo", "menu.redo", "Redo", key(true, Code::KeyZ)),
            &separator(),
            &PredefinedMenuItem::cut(Some(&l("menu.cut", "Cut"))),
            &PredefinedMenuItem::copy(Some(&l("menu.copy", "Copy"))),
            &PredefinedMenuItem::paste(Some(&l("menu.paste", "Paste"))),
            &PredefinedMenuItem::select_all(Some(&l("menu.selectAll", "Select All"))),
            &separator(),
            &item("find", "menu.find", "Find…", key(false, Code::KeyF)),
        ],
    )?)?;
    let compact = CheckMenuItem::with_id(
        "compact",
        l("settings.densityCompact", "Compact"),
        true,
        compact,
        None,
    );
    bar.append(&Submenu::with_items(
        l("menu.view", "View"),
        true,
        &[
            &item(
                "toggle-sidebar",
                "navigation.toggleSidebar",
                "Toggle Sidebar",
                key(false, Code::Backslash),
            ),
            &item(
                "command-palette",
                "workspace.commandPalette",
                "Command Palette…",
                key(true, Code::KeyP),
            ),
            &compact,
            &separator(),
            &toggle_source,
            &separator(),
            &item(
                "zoom-in",
                "writing.zoomIn",
                "Zoom In",
                key(false, Code::Equal),
            ),
            &item(
                "zoom-out",
                "writing.zoomOut",
                "Zoom Out",
                key(false, Code::Minus),
            ),
            &item(
                "zoom-reset",
                "writing.zoomReset",
                "Actual Size",
                key(false, Code::Digit0),
            ),
        ],
    )?)?;
    let window = Submenu::with_items(
        l("menu.window", "Window"),
        true,
        &[
            &PredefinedMenuItem::minimize(Some(&l("menu.minimize", "Minimize"))),
            &PredefinedMenuItem::maximize(Some(&l("menu.zoomWindow", "Zoom"))),
            &separator(),
            &item(
                "next-tab",
                "workspace.nextTab",
                "Next Tab",
                Some(Accelerator::new(Modifiers::CONTROL, Code::Tab)),
            ),
            &item(
                "previous-tab",
                "workspace.previousTab",
                "Previous Tab",
                Some(Accelerator::new(
                    Modifiers::CONTROL | Modifiers::SHIFT,
                    Code::Tab,
                )),
            ),
        ],
    )?;
    bar.append(&window)?;
    #[cfg(target_os = "macos")]
    window.set_as_windows_menu_for_nsapp();
    let menus = Menus {
        bar,
        compact,
        compile,
        markdown: vec![export_html, toggle_source],
        export_pdf,
        export_pdf_labels,
    };
    menus.fit(false);
    Ok(menus)
}
