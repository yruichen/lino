//! A window's tabs: choosing, cycling, labelling and removing them, the tab strip the
//! page draws, and closing a whole window tab by tab.
use super::{Host, Tab, TabId};
use crate::UserEvent;
use serde_json::{json, Value};
use tao::window::WindowId;

impl Host {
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
                "current": self.current_entry(id),
                "presentation": self.presentation,
                "sidebarView": self.frames.get(&frame).map(|entry| &entry.sidebar_view),
                "sidebarSearch": self.frames.get(&frame).map(|entry| &entry.sidebar_search),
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
    /// What a tab is called: its file's name, also while the file is still opening, or
    /// "Untitled", "Untitled 2", … by the number its untitled document took.
    pub fn tab_label(&self, tab: &Tab) -> String {
        if tab.library {
            return self.text("reading.papers", "Papers", &[]);
        }
        if let Some(label) = &tab.document.label {
            return label.clone();
        }
        if let Some(name) = tab.coming.as_ref().and_then(|path| path.file_name()) {
            return name.to_string_lossy().into_owned();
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
        let labels: Vec<(TabId, String)> = tabs
            .iter()
            .filter_map(|id| Some((*id, self.tab_label(self.tabs.get(id)?))))
            .collect();
        Value::Array(
            labels
                .iter()
                .filter_map(|(id, label)| {
                    let tab = self.tabs.get(id)?;
                    // Projects each have a main.tex: two tabs of one name also say which
                    // folder each is in.
                    let shared = labels.iter().filter(|(_, other)| other == label).count() > 1;
                    let folder = shared
                        .then(|| {
                            tab.coming
                                .clone()
                                .or_else(|| tab.reading.clone())
                                .or_else(|| tab.picture.clone())
                                .or_else(|| self.document_file(*id))
                        })
                        .flatten()
                        .and_then(|path| {
                            Some(path.parent()?.file_name()?.to_string_lossy().into_owned())
                        });
                    Some(json!({
                        "id": id,
                        "label": label,
                        // Its mark in the strip; a document's follows from its name.
                        "kind": tab.library.then_some("papers"),
                        "folder": folder,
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
        self.end_picture(id);
        // A PDF the Library was reading for its identifier.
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
}
