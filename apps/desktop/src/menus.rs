//! The application menu bar, in the interface language. Items carry stable ids; the
//! event loop maps them to actions.
use crate::i18n::t;
#[cfg(target_os = "macos")]
use muda::AboutMetadata;
use muda::{
    accelerator::{Accelerator, Code, Modifiers},
    CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu,
};
use std::cell::{Cell, RefCell};

pub struct Menus {
    // macOS and Windows attach the bar to the app and window; on Linux each page is a
    // window of its own, which a bar would never reach, so the page sends its keys.
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    pub bar: Menu,
    pub compact: CheckMenuItem,
    pub word_count: CheckMenuItem,
    /// Checks for updates, or restarts into one that is downloaded.
    updates: MenuItem,
    updates_labels: [String; 2],
    /// Items that belong to one kind of document; the active tab's kind enables them.
    compile: MenuItem,
    /// Markdown's commands; those in `LATEX_MARKUP_COMMANDS` stay on for LaTeX, which
    /// writes them as TeX markup.
    markdown: Vec<MenuItem>,
    /// ⌘B compiles in a LaTeX document, so Format starts with a Bold that has no
    /// shortcut there. muda cannot clear an item's shortcut on macOS, and a menu shortcut
    /// reaches the menu before the page, so the two items swap instead.
    format: Submenu,
    bold: MenuItem,
    bold_latex: MenuItem,
    latex_bold_shown: Cell<bool>,
    export_pdf: MenuItem,
    export_pdf_labels: [String; 2],
    /// File ▸ Open Recent and the Dock menu list the same recent files; an item's id is
    /// its index here.
    recent_menu: Submenu,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    dock: Submenu,
    dock_fixed: usize,
    recent: RefCell<Vec<String>>,
    clear_recent: String,
    /// Every item with a shortcut. On Linux each page is a window of its own, so the
    /// menus' shortcuts never reach them there; the page sends its keys here instead
    /// (`shortcut`).
    shortcuts: Vec<(Accelerator, MenuItem)>,
}

/// Editor commands the menus send through the page, which keeps them away from a
/// focused text field such as Settings or Quick Open.
pub const EDITOR_PREFIX: &str = "editor:";
const RECENT_PREFIX: &str = "recent:";
/// How many recent files the menus offer.
const RECENT_SHOWN: usize = 15;

/// The tools the active document's kind offers.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Tools {
    Markdown,
    Latex,
    Bibliography,
    /// A plain text or code file: no Markdown or TeX markup to apply and nothing to export.
    Text,
    /// A CSV or TSV file shown as a table: like text, with a switch to its source.
    Table,
    /// A PDF read in its own tab: nothing to format, compile or export.
    Reading,
}

/// A shortcut as the page names a key press: `Ctrl+Alt+Shift+KeyP`, with the
/// modifiers in that order and the key's code as `KeyboardEvent.code` gives it.
pub fn shortcut_name(accelerator: &Accelerator) -> String {
    let modifiers = accelerator.modifiers();
    let mut name = String::new();
    for (modifier, word) in [
        (Modifiers::CONTROL, "Ctrl+"),
        (Modifiers::ALT, "Alt+"),
        (Modifiers::SHIFT, "Shift+"),
        (Modifiers::META, "Meta+"),
    ] {
        if modifiers.contains(modifier) {
            name.push_str(word);
        }
    }
    name + &accelerator.key().to_string()
}

impl Menus {
    /// The key presses the menus answer, for the page to keep from the page's own use.
    pub fn shortcut_names(&self) -> Vec<String> {
        let mut names: Vec<String> = self
            .shortcuts
            .iter()
            .map(|(accelerator, _)| shortcut_name(accelerator))
            .collect();
        names.sort();
        names.dedup();
        names
    }
    /// The menu item a key press chooses, as its menu would: an enabled item, and the
    /// app's own command before a Format item with the same keys (Ctrl+B compiles LaTeX).
    pub fn shortcut(&self, name: &str) -> Option<String> {
        let mut matches: Vec<&MenuItem> = self
            .shortcuts
            .iter()
            .filter(|(accelerator, item)| shortcut_name(accelerator) == name && item.is_enabled())
            .map(|(_, item)| item)
            .collect();
        matches.sort_by_key(|item| item.id().0.starts_with(EDITOR_PREFIX));
        matches.first().map(|item| item.id().0.clone())
    }
    /// Check for Updates becomes Restart to Update once an update is downloaded.
    pub fn fit_updates(&self, ready: bool) {
        self.updates
            .set_text(&self.updates_labels[usize::from(ready)]);
    }
    /// Fits the menus to the active document: LaTeX compiles, saves its PDF and formats
    /// with TeX markup; Markdown formats, switches source mode and exports; a bibliography
    /// only switches between its library and its source; a PDF being read has none of these.
    pub fn fit(&self, tools: Tools) {
        let latex = tools == Tools::Latex;
        self.compile.set_enabled(latex);
        for item in &self.markdown {
            item.set_enabled(match tools {
                Tools::Markdown => true,
                Tools::Latex => latex_markup(item),
                Tools::Bibliography | Tools::Table => item.id().0 == "toggle-source",
                Tools::Text | Tools::Reading => false,
            });
        }
        self.export_pdf.set_enabled(!matches!(
            tools,
            Tools::Bibliography | Tools::Text | Tools::Table | Tools::Reading
        ));
        if self.latex_bold_shown.replace(latex) != latex {
            let (shown, hidden) = if latex {
                (&self.bold_latex, &self.bold)
            } else {
                (&self.bold, &self.bold_latex)
            };
            let _ = self.format.remove(hidden);
            let _ = self.format.insert(shown, 0);
        }
        self.export_pdf
            .set_text(&self.export_pdf_labels[usize::from(latex)]);
    }
    /// Lists recent files in File ▸ Open Recent and the Dock menu, when they changed.
    pub fn set_recent(&self, paths: &[String]) {
        let shown: Vec<String> = paths.iter().take(RECENT_SHOWN).cloned().collect();
        if *self.recent.borrow() == shown && !self.recent_menu.items().is_empty() {
            return;
        }
        while self.recent_menu.remove_at(0).is_some() {}
        while self.dock.remove_at(self.dock_fixed).is_some() {}
        let entry = |index: usize, path: &str| {
            let name = std::path::Path::new(path)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| path.to_owned());
            MenuItem::with_id(format!("{RECENT_PREFIX}{index}"), name, true, None)
        };
        for (index, path) in shown.iter().enumerate() {
            let _ = self.recent_menu.append(&entry(index, path));
            let _ = self.dock.append(&entry(index, path));
        }
        if !shown.is_empty() {
            let _ = self.recent_menu.append(&PredefinedMenuItem::separator());
        }
        let _ = self.recent_menu.append(&MenuItem::with_id(
            "clear-recent",
            &self.clear_recent,
            !shown.is_empty(),
            None,
        ));
        *self.recent.borrow_mut() = shown;
    }
    /// The recent file a menu item stands for.
    pub fn recent_path(&self, id: &str) -> Option<String> {
        let index: usize = id.strip_prefix(RECENT_PREFIX)?.parse().ok()?;
        self.recent.borrow().get(index).cloned()
    }
    /// Whether the menus are fitted to a bibliography: nothing to format, compile or
    /// export, only the switch between library and source.
    pub fn bibliography_tools(&self) -> bool {
        !self.compile.is_enabled()
            && !self.export_pdf.is_enabled()
            && self
                .markdown
                .iter()
                .all(|item| item.is_enabled() == (item.id().0 == "toggle-source"))
    }
    /// Whether the menus are fitted to a PDF being read: nothing to format, compile or
    /// export.
    pub fn reading_tools(&self) -> bool {
        !self.compile.is_enabled()
            && !self.export_pdf.is_enabled()
            && self.markdown.iter().all(|item| !item.is_enabled())
    }
    /// Whether the menus are fitted to a LaTeX document.
    pub fn latex_tools(&self) -> bool {
        self.compile.is_enabled()
            && self
                .markdown
                .iter()
                .all(|item| item.is_enabled() == latex_markup(item))
            // Format's Bold is the one without ⌘B, which stays Compile.
            && self.latex_bold_shown.get()
    }
}

/// Whether a LaTeX document carries out this Format command too.
fn latex_markup(item: &MenuItem) -> bool {
    item.id()
        .0
        .strip_prefix(EDITOR_PREFIX)
        .is_some_and(|command| lino_protocol::LATEX_MARKUP_COMMANDS.contains(&command))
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
/// The editor's own shortcut for a command, from the table the editor binds, so the
/// menu shows and sends exactly what the keyboard does.
fn editor_shortcut(command: &str) -> Option<Accelerator> {
    let shortcut = lino_protocol::MARKDOWN_SHORTCUTS
        .iter()
        .find(|shortcut| shortcut.command == command)?;
    let code = match shortcut.key {
        "=" => Code::Equal,
        "-" => Code::Minus,
        "\\" => Code::Backslash,
        "[" => Code::BracketLeft,
        "]" => Code::BracketRight,
        key => {
            let character = key.chars().next()?.to_ascii_uppercase();
            match character {
                '0'..='9' => format!("Digit{character}").parse().ok()?,
                'A'..='Z' => format!("Key{character}").parse().ok()?,
                _ => return None,
            }
        }
    };
    let mut modifiers = Modifiers::empty();
    for modifier in shortcut.modifiers {
        modifiers |= match *modifier {
            "command" => primary(),
            "shift" => Modifiers::SHIFT,
            "option" => Modifiers::ALT,
            "control" => Modifiers::CONTROL,
            _ => return None,
        };
    }
    Some(Accelerator::new(modifiers, code))
}

/// The Dock menu macOS asks the app delegate for. tao's delegate has no such method, so
/// one is added that returns the current menu; each rebuild of the menus points it anew.
#[cfg(target_os = "macos")]
mod dock {
    use objc2::{
        ffi::class_addMethod,
        msg_send,
        runtime::{AnyClass, AnyObject, Imp, Sel},
        sel,
    };
    use std::{
        ffi::c_void,
        sync::{
            atomic::{AtomicPtr, Ordering},
            Once,
        },
    };

    static MENU: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

    extern "C-unwind" fn dock_menu(_: &AnyObject, _: Sel, _: *mut AnyObject) -> *mut c_void {
        MENU.load(Ordering::Acquire)
    }

    pub fn install(menu: *mut c_void) {
        MENU.store(menu, Ordering::Release);
        static ADDED: Once = Once::new();
        ADDED.call_once(|| {
            let Some(application) = AnyClass::get(c"NSApplication") else {
                return;
            };
            // SAFETY: plain messages to the shared application on the main thread, where
            // the menus are built; the added method only reads a pointer the menus keep
            // alive, and its type encoding matches `-(NSMenu *)applicationDockMenu:(id)`.
            unsafe {
                let app: *mut AnyObject = msg_send![application, sharedApplication];
                let delegate: *mut AnyObject = msg_send![app, delegate];
                let Some(delegate) = delegate.as_ref() else {
                    return;
                };
                let imp: Imp = std::mem::transmute(dock_menu as extern "C-unwind" fn(_, _, _) -> _);
                class_addMethod(
                    delegate.class() as *const AnyClass as *mut AnyClass,
                    sel!(applicationDockMenu:),
                    imp,
                    c"@@:@".as_ptr(),
                );
            }
        });
    }
}

pub fn build(compact: bool, show_word_count: bool, locale: &str) -> muda::Result<Menus> {
    let l = |key: &str, fallback: &str| t(locale, key, fallback, &[]);
    let shortcuts = RefCell::new(Vec::new());
    let item = |id: &str, key: &str, fallback: &str, accelerator: Option<Accelerator>| {
        let entry = MenuItem::with_id(id, l(key, fallback), true, accelerator);
        if let Some(accelerator) = accelerator {
            shortcuts.borrow_mut().push((accelerator, entry.clone()));
        }
        entry
    };
    let bar = Menu::new();
    // Formatting goes along, for mail and word processors; the whole note when nothing is
    // selected. Markdown only: it is enabled with the Format items below.
    let copy_rich_text = item(
        "editor:copy-rich-text",
        "menu.copyRichText",
        "Copy as Rich Text",
        alt_key(Code::KeyC),
    );
    let separator = PredefinedMenuItem::separator;
    let quit = item("quit", "menu.quit", "Quit Lino", key(false, Code::KeyQ));
    let settings = item(
        "settings",
        "menu.settings",
        "Settings…",
        key(false, Code::Comma),
    );
    let updates_labels = [
        l("updates.checkMenu", "Check for Updates…"),
        l("updates.restartMenu", "Restart to Update"),
    ];
    let updates = MenuItem::with_id("check-updates", &updates_labels[0], true, None);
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
            &updates,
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
    let export_docx = item("export-docx", "export.docx", "Export Word Document…", None);
    let export_latex = item("export-latex", "export.latex", "Export LaTeX…", None);
    let export_slides = item("export-slides", "export.slides", "Export Slides…", None);
    let export_epub = item("export-epub", "export.epub", "Export EPUB…", None);
    let export_pdf_labels = [l("export.pdf", "Export PDF…"), "Save PDF…".to_owned()];
    let export_pdf = item("export-pdf", "export.pdf", "Export PDF…", None);
    let toggle_source = item(
        "toggle-source",
        "menu.toggleSource",
        "Toggle Source Mode",
        key(false, Code::Slash),
    );
    let recent_menu = Submenu::new(l("menu.openRecent", "Open Recent"), true);
    // Markdown only, like the Format menu: it is enabled with the other editor items below.
    let version_history = MenuItem::with_id(
        format!("{EDITOR_PREFIX}version-history"),
        l("history.menu", "Version History…"),
        true,
        None,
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
            &recent_menu,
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
            &item("my-library", "library.title", "My References", None),
            &separator(),
            &item("save", "menu.save", "Save", key(false, Code::KeyS)),
            &item("save-as", "menu.saveAs", "Save As…", key(true, Code::KeyS)),
            &item("reload", "menu.reload", "Reload File…", None),
            &version_history,
            &item(
                "restore-draft",
                "menu.recovery",
                "Recover Unsaved Documents…",
                None,
            ),
            &separator(),
            &compile,
            &item("export", "export.menu", "Export…", alt_key(Code::KeyE)),
            &export_html,
            &export_docx,
            &export_slides,
            &export_epub,
            &export_pdf,
            &export_latex,
            &item("print", "export.print", "Print…", alt_key(Code::KeyP)),
            &separator(),
            &item("close", "menu.close", "Close", key(false, Code::KeyW)),
        ],
    )?;
    #[cfg(not(target_os = "macos"))]
    file.append_items(&[&separator(), &settings, &updates, &separator(), &quit])?;
    bar.append(&file)?;
    // Text tools every editable document has; a document without them ignores them.
    let text_item = |command: &str, key: &str, fallback: &str| {
        MenuItem::with_id(
            format!("{EDITOR_PREFIX}{command}"),
            l(key, fallback),
            true,
            None,
        )
    };
    let lines = Submenu::with_items(
        l("text.lines", "Lines"),
        true,
        &[
            &text_item("sort-lines", "text.sortLines", "Sort Lines"),
            &text_item(
                "sort-lines-descending",
                "text.sortLinesDescending",
                "Sort Lines Descending",
            ),
            &text_item("reverse-lines", "text.reverseLines", "Reverse Lines"),
            &text_item("unique-lines", "text.uniqueLines", "Remove Duplicate Lines"),
            &separator(),
            &text_item("join-lines", "text.joinLines", "Join Lines"),
            &text_item(
                "trim-whitespace",
                "text.trimWhitespace",
                "Trim Trailing Whitespace",
            ),
        ],
    )?;
    let case = Submenu::with_items(
        l("text.case", "Change Case"),
        true,
        &[
            &text_item("uppercase", "text.uppercase", "Make Uppercase"),
            &text_item("lowercase", "text.lowercase", "Make Lowercase"),
            &text_item("title-case", "text.titleCase", "Capitalize Words"),
        ],
    )?;
    // Several cursors, in every kind of text document; in a PDF being read ⌘D marks the
    // page instead (the page decides, see `menuCommand`).
    let selection = Submenu::with_items(
        l("menu.selection", "Selection"),
        true,
        &[
            &item(
                "editor:select-next-occurrence",
                "menu.selectNextOccurrence",
                "Select Next Occurrence",
                key(false, Code::KeyD),
            ),
            &item(
                "editor:select-all-occurrences",
                "menu.selectAllOccurrences",
                "Select All Occurrences",
                key(true, Code::KeyD),
            ),
            &separator(),
            &item(
                "editor:add-cursor-above",
                "menu.addCursorAbove",
                "Add Cursor Above",
                alt_key(Code::ArrowUp),
            ),
            &item(
                "editor:add-cursor-below",
                "menu.addCursorBelow",
                "Add Cursor Below",
                alt_key(Code::ArrowDown),
            ),
            &item(
                "editor:split-selection-lines",
                "menu.splitSelectionLines",
                "Split into Lines",
                None,
            ),
        ],
    )?;
    // Read Aloud speaks Markdown prose; the items join Markdown's below.
    let read_aloud = item("editor:read-aloud", "menu.readAloud", "Read Aloud", None);
    let stop_reading = item(
        "editor:stop-reading",
        "menu.stopReading",
        "Stop Reading Aloud",
        None,
    );
    let speech = Submenu::with_items(
        l("menu.speech", "Speech"),
        true,
        &[&read_aloud, &stop_reading],
    )?;
    bar.append(&Submenu::with_items(
        l("menu.edit", "Edit"),
        true,
        &[
            // Undo belongs to the editor's own history, not the web view's; the page
            // gives it to a focused text field instead.
            &item("editor:undo", "menu.undo", "Undo", key(false, Code::KeyZ)),
            &item("editor:redo", "menu.redo", "Redo", key(true, Code::KeyZ)),
            &separator(),
            &PredefinedMenuItem::cut(Some(&l("menu.cut", "Cut"))),
            &PredefinedMenuItem::copy(Some(&l("menu.copy", "Copy"))),
            &copy_rich_text,
            &PredefinedMenuItem::paste(Some(&l("menu.paste", "Paste"))),
            // The page's own paste turns copied web text into Markdown; this keeps it plain.
            &item(
                "paste-plain",
                "menu.pastePlain",
                "Paste as Plain Text",
                Some(Accelerator::new(
                    primary() | Modifiers::ALT | Modifiers::SHIFT,
                    Code::KeyV,
                )),
            ),
            &PredefinedMenuItem::select_all(Some(&l("menu.selectAll", "Select All"))),
            &selection,
            &separator(),
            &item("find", "menu.find", "Find…", key(false, Code::KeyF)),
            &separator(),
            &lines,
            &case,
            &item(
                "find-in-folder",
                "search.findInFolder",
                "Find in Folder…",
                key(true, Code::KeyF),
            ),
            &separator(),
            &speech,
        ],
    )?)?;
    let compact = CheckMenuItem::with_id(
        "compact",
        l("settings.densityCompact", "Compact"),
        true,
        compact,
        None,
    );
    let word_count = CheckMenuItem::with_id(
        "word-count",
        l("writing.statistics", "Word Count"),
        true,
        show_word_count,
        None,
    );
    // Format: every Markdown command with the shortcut the editor binds for it.
    let markdown = RefCell::new(vec![version_history.clone(), read_aloud, stop_reading]);
    let editor_item = |command: &str, label: String| {
        // ⌘0 stays Actual Size in View; the editor binds it for Paragraph too.
        let accelerator = (command != "paragraph")
            .then(|| editor_shortcut(command))
            .flatten();
        let entry = MenuItem::with_id(
            format!("{EDITOR_PREFIX}{command}"),
            label,
            true,
            accelerator,
        );
        if let Some(accelerator) = accelerator {
            shortcuts.borrow_mut().push((accelerator, entry.clone()));
        }
        markdown.borrow_mut().push(entry.clone());
        entry
    };
    let format_item =
        |command: &str, key: &str, fallback: &str| editor_item(command, l(key, fallback));
    let heading = Submenu::new(l("format.heading", "Heading"), true);
    heading.append(&format_item("paragraph", "format.paragraph", "Paragraph"))?;
    for level in 1..=6 {
        let label = t(
            locale,
            "format.headingLevel",
            "Heading %ld",
            &[&level.to_string()],
        );
        heading.append(&editor_item(&format!("heading-{level}"), label))?;
    }
    let templates = Submenu::with_items(
        l("templates.menu", "Template"),
        true,
        &[
            &format_item("template-essay", "templates.essay", "Essay"),
            &format_item("template-paper", "templates.paper", "Paper"),
            &format_item("template-reading", "templates.reading", "Reading notes"),
            &format_item("template-lecture", "templates.lecture", "Lecture notes"),
            &format_item("template-meeting", "templates.meeting", "Meeting notes"),
            &format_item("template-journal", "templates.journal", "Journal"),
        ],
    )?;
    let insert = Submenu::with_items(
        l("format.insertMenu", "Insert"),
        true,
        &[
            &format_item("insert-table", "format.insertTable", "Insert Table…"),
            &format_item("image-import", "format.imageImport", "Import Image File…"),
            &format_item("math-inline", "format.mathInline", "Inline Formula"),
            &format_item("math-block", "format.mathBlock", "Formula Block"),
            &format_item("insert-diagram", "format.diagram", "Mermaid Diagram"),
            &separator(),
            &format_item("horizontal-rule", "format.rule", "Insert Horizontal Rule"),
            &format_item("insert-footnote", "format.footnote", "Insert Footnote"),
            &format_item("insert-toc", "format.toc", "Insert Contents"),
            &format_item("insert-callout", "format.callout", "Insert Callout"),
            &format_item(
                "insert-frontmatter",
                "format.metadata",
                "Insert Document Information",
            ),
            &separator(),
            &templates,
            &separator(),
            &format_item("insert-snippet", "format.snippet", "Snippet…"),
        ],
    )?;
    // Review: suggestions and comments written as review marks, in the order a reviewer
    // works through them.
    let review = Submenu::with_items(
        l("review.menu", "Review"),
        true,
        &[
            &format_item("suggest-edits", "review.suggest", "Suggest Edits"),
            &format_item("add-comment", "review.addComment", "Add Comment"),
            &separator(),
            &format_item("accept-change", "review.acceptChange", "Accept Change"),
            &format_item("reject-change", "review.rejectChange", "Reject Change"),
            &format_item("next-change", "review.nextChange", "Next Change"),
            &format_item(
                "previous-change",
                "review.previousChange",
                "Previous Change",
            ),
            &separator(),
            &format_item(
                "accept-all-changes",
                "review.acceptAll",
                "Accept All Suggestions",
            ),
            &format_item(
                "reject-all-changes",
                "review.rejectAll",
                "Reject All Suggestions",
            ),
        ],
    )?;
    let bold = format_item("bold", "format.bold", "Bold");
    let format = Submenu::with_items(
        l("format.title", "Format"),
        true,
        &[
            &bold,
            &format_item("italic", "format.italic", "Italic"),
            &format_item("strikethrough", "format.strikethrough", "Strikethrough"),
            &format_item("highlight", "format.highlight", "Highlight"),
            &format_item("inline-code", "format.inlineCode", "Inline Code"),
            &format_item("superscript", "format.superscript", "Superscript"),
            &format_item("subscript", "format.subscript", "Subscript"),
            &format_item("link", "format.link", "Link"),
            &format_item(
                "clear-formatting",
                "format.clearInline",
                "Clear Inline Formatting",
            ),
            &separator(),
            &heading,
            &format_item("promote-section", "sections.promote", "Promote Section"),
            &format_item("demote-section", "sections.demote", "Demote Section"),
            &format_item("move-section-up", "sections.moveUp", "Move Section Up"),
            &format_item(
                "move-section-down",
                "sections.moveDown",
                "Move Section Down",
            ),
            &separator(),
            &format_item("bullet-list", "format.bulletList", "Bulleted List"),
            &format_item("ordered-list", "format.orderedList", "Numbered List"),
            &format_item("task-list", "format.taskList", "Task List"),
            &format_item("toggle-task", "format.toggleTask", "Toggle Task Completion"),
            &format_item("blockquote", "format.blockquote", "Block Quote"),
            &format_item("code-block", "format.codeBlock", "Code Block"),
            &format_item("indent", "format.indent", "Increase Indent"),
            &format_item("outdent", "format.outdent", "Decrease Indent"),
            &separator(),
            &insert,
            &review,
        ],
    )?;
    bar.append(&format)?;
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
            &item("show-files", "navigation.files", "Files", None),
            &item("show-outline", "writing.outline", "Outline", None),
            &item(
                "toggle-inspector",
                "navigation.toggleInspector",
                "Toggle Inspector",
                alt_key(Code::KeyI),
            ),
            &item("show-library", "reading.papers", "Papers", None),
            &compact,
            &separator(),
            &toggle_source,
            &item("editor:focus-mode", "writing.focus", "Focus Mode", None),
            &item(
                "editor:typewriter-mode",
                "writing.typewriter",
                "Typewriter Mode",
                None,
            ),
            &format_item("check-writing", "writing.check", "Check Writing"),
            &format_item("show-changes", "compare.show", "Show Changes Since Saved"),
            &word_count,
            &format_item(
                "review-flashcards",
                "writing.reviewFlashcards",
                "Review Flashcards",
            ),
            &separator(),
            &format_item(
                "toggle-fold",
                "sections.toggleFold",
                "Fold or Unfold Section",
            ),
            &format_item("fold-all", "sections.foldAll", "Fold All Sections"),
            &format_item("unfold-all", "sections.unfoldAll", "Unfold All Sections"),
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
            &separator(),
            &item("welcome", "setup.openGuide", "Welcome to Lino…", None),
        ],
    )?;
    bar.append(&window)?;
    #[cfg(target_os = "macos")]
    window.set_as_windows_menu_for_nsapp();
    // Right-clicking the Dock icon: new and open, My References, then the recent files.
    let dock = Submenu::with_items(
        "Lino",
        true,
        &[
            &item("new", "menu.new", "New", None),
            &item("new-window", "menu.newWindow", "New Window", None),
            &item("open", "menu.open", "Open…", None),
            &item("open-folder", "workspace.openFolder", "Open Folder…", None),
            &item("my-library", "library.title", "My References", None),
            &separator(),
        ],
    )?;
    #[cfg(target_os = "macos")]
    {
        use muda::ContextMenu;
        dock::install(dock.ns_menu());
    }
    let mut markdown = markdown.into_inner();
    markdown.extend([
        export_html,
        export_docx,
        export_epub,
        export_latex,
        export_slides,
        toggle_source,
        copy_rich_text,
    ]);
    let menus = Menus {
        bar,
        compact,
        word_count,
        compile,
        markdown,
        format,
        bold_latex: MenuItem::with_id(format!("{EDITOR_PREFIX}bold"), bold.text(), true, None),
        bold,
        latex_bold_shown: Cell::new(false),
        export_pdf,
        export_pdf_labels,
        recent_menu,
        dock_fixed: dock.items().len(),
        dock,
        recent: RefCell::new(vec![]),
        clear_recent: l("menu.clearRecent", "Clear Menu"),
        shortcuts: shortcuts.into_inner(),
        updates,
        updates_labels,
    };
    menus.fit(Tools::Markdown);
    Ok(menus)
}
