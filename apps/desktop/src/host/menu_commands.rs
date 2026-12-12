//! The menu bar in use: building it in the interface language, fitting it to the
//! focused tab, and carrying out the command a menu item names.
use super::{locale, script_string, Host, Initial, Placement, TabId};
use crate::menus;
use std::path::PathBuf;

impl Host {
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

    /// Paste as Plain Text: the clipboard's text, read here because a page may only read
    /// the clipboard inside a paste it was given, goes to the page as it is.
    fn paste_plain(&self, id: TabId) {
        match arboard::Clipboard::new().and_then(|mut clipboard| clipboard.get_text()) {
            Ok(text) if !text.is_empty() => {
                self.shell(id, &format!("pastePlain({})", script_string(&text)))
            }
            _ => self.notice(
                id,
                &self.text("paste.noText", "The clipboard holds no text to paste.", &[]),
            ),
        }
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
            "paste-plain" => self.paste_plain(id),
            "find" => self.command(id, "find"),
            "undo" | "redo" | "toggle-source" | "zoom-in" | "zoom-out" | "zoom-reset" => {
                self.command(id, menu)
            }
            _ => {}
        }
    }
}
