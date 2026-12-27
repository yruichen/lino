//! Pictures in a tab of their own (decision 0029). The host reads the file on a worker
//! thread and serves it to that tab's page only; the page draws it, zooms and turns it.
//! The file is only ever read, and read again when another app changes it.
use crate::{
    export::decode_base64,
    files::open_externally,
    host::{script_string, Host, Initial, Placement, TabId},
    resources::copy_image_to_clipboard,
    UserEvent,
};
use lino_protocol::OpenedPicture;
use lino_runtime::pictures;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

/// A picture as read: what the page is told, and the bytes it is served.
pub struct PictureRead {
    opened: OpenedPicture,
    bytes: Arc<Vec<u8>>,
}

/// Where a tab's picture is served beside its page. The name keeps its extension, which
/// says what kind it is.
fn served(id: TabId, path: &Path) -> String {
    let extension = path
        .extension()
        .map(|extension| extension.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    format!("picture/{id}.{extension}")
}

fn name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

impl Host {
    pub fn is_picture(&self, id: TabId) -> bool {
        self.tabs.get(&id).is_some_and(|tab| tab.picture.is_some())
    }
    /// The tab showing `path`, if one is.
    pub fn picture_tab_of(&self, path: &Path) -> Option<TabId> {
        let path = path.canonicalize().ok()?;
        self.tabs
            .iter()
            .find(|(_, tab)| tab.picture.as_deref() == Some(path.as_path()))
            .map(|(id, _)| *id)
    }
    /// A picture opens in a tab of its own, or shows the tab that has it.
    pub fn open_picture(&mut self, path: PathBuf, own_window: bool) {
        if self.focus_open(&path) {
            return;
        }
        let placement = if own_window {
            Placement::Window
        } else {
            Placement::Tab
        };
        self.pending.push((placement, Initial::Open(path)));
    }
    /// Shows `path` in the tab: names it and watches the file, then reads it.
    pub fn show_picture(&mut self, id: TabId, path: PathBuf) {
        let path = path.canonicalize().unwrap_or(path);
        let proxy = Mutex::new(self.proxy.clone());
        let Some(tab) = self.tabs.get_mut(&id) else {
            return;
        };
        tab.document.label = Some(name(&path));
        tab.document.has_file = true;
        tab.picture = Some(path.clone());
        tab.picture_watch = pictures::watch_picture(
            &path,
            Arc::new(move || {
                if let Ok(proxy) = proxy.lock() {
                    let _ = proxy.send_event(UserEvent::PictureChanged(id));
                }
            }),
        )
        .ok();
        let frame = tab.frame;
        self.push_tabs(frame);
        self.fit_menus();
        self.push_folders(id);
        self.read_picture(id);
    }
    /// Reads the tab's picture off the window thread; also after its file changed.
    pub fn read_picture(&mut self, id: TabId) {
        let Some(tab) = self.tabs.get_mut(&id) else {
            return;
        };
        let Some(path) = tab.picture.clone() else {
            return;
        };
        tab.picture_reads += 1;
        let (read, proxy) = (tab.picture_reads, self.proxy.clone());
        std::thread::spawn(move || {
            let picture = pictures::read_picture(&path)
                .map(|bytes| {
                    let beside = pictures::pictures_beside(&path);
                    let index = beside.iter().position(|other| *other == path);
                    PictureRead {
                        opened: OpenedPicture {
                            url: format!("./{}?{read}", served(id, &path)),
                            name: name(&path),
                            bytes: u32::try_from(bytes.len()).unwrap_or(u32::MAX),
                            index: index.map_or(1, |index| index as u32 + 1),
                            count: beside.len().max(1) as u32,
                        },
                        bytes: Arc::new(bytes),
                    }
                })
                .map_err(|failure| failure.message);
            let _ = proxy.send_event(UserEvent::Picture(id, read, picture));
        });
    }
    /// The latest reading of the tab's picture; the page shows it and reports back.
    pub fn picture_read(&mut self, id: TabId, read: u64, picture: Result<PictureRead, String>) {
        let Some(path) = self
            .tabs
            .get(&id)
            .filter(|tab| tab.picture_reads == read)
            .and_then(|tab| tab.picture.clone())
        else {
            return;
        };
        self.end_picture(id);
        match picture {
            Ok(picture) => {
                if let Ok(mut files) = self.pdfs.lock() {
                    files.insert(served(id, &path), picture.bytes);
                }
                // Leafing through a folder does not fill the recent files.
                if self.tabs.get(&id).is_some_and(|tab| tab.opening) {
                    let _ = self.runtime.note_navigation_file(&path);
                    self.refresh_recent();
                }
                let json = serde_json::to_string(&picture.opened).unwrap_or_default();
                self.shell(id, &format!("openPicture({json})"));
            }
            Err(message) => self.shell(
                id,
                &format!(
                    "pictureFailed({}, {})",
                    script_string(&name(&path)),
                    script_string(&message)
                ),
            ),
        }
    }
    /// The page shows its picture, or why it cannot: a new tab comes into view.
    pub fn picture_shown(&mut self, id: TabId) {
        if !self
            .tabs
            .get(&id)
            .is_some_and(|tab| tab.picture.is_some() && tab.opening)
        {
            return;
        }
        self.first_document_attached(id);
        self.focus_editor(id);
        self.first_document_shown(id);
    }
    /// A tab that shows another picture, or closed, no longer serves the one it had.
    pub fn end_picture(&self, id: TabId) {
        if let Ok(mut files) = self.pdfs.lock() {
            files.retain(|name, _| !name.starts_with(&format!("picture/{id}.")));
        }
    }
    /// The page's own actions on its picture.
    pub fn picture_message(&mut self, id: TabId, message: &Value) {
        let Some(path) = self.tabs.get(&id).and_then(|tab| tab.picture.clone()) else {
            return;
        };
        match message["action"].as_str().unwrap_or_default() {
            "shown" => self.picture_shown(id),
            "reveal" => open_externally(&path, true),
            "open" => open_externally(&path, false),
            action @ ("next" | "previous") => {
                let beside = pictures::pictures_beside(&path);
                let count = beside.len();
                // One that was deleted meanwhile leaves its place to the first.
                let at = beside.iter().position(|other| *other == path).unwrap_or(0);
                let step = if action == "next" {
                    1
                } else {
                    count.max(1) - 1
                };
                if let Some(next) = beside.get((at + step) % count.max(1)) {
                    if *next != path {
                        self.show_picture(id, next.clone());
                    }
                }
            }
            "copy" => {
                // The page sends what it shows as a PNG: it reads kinds the host does not,
                // and it knows which way up the picture is.
                let copied = decode_base64(message["png"].as_str().unwrap_or_default())
                    .and_then(|png| copy_image_to_clipboard(&png));
                let notice = match copied {
                    Ok(()) => self.text("picture.copied", "Picture copied.", &[]),
                    Err(_) => self.text(
                        "picture.copyFailed",
                        "The picture could not be copied.",
                        &[],
                    ),
                };
                self.notice(id, &notice);
            }
            _ => {}
        }
    }
    /// Menu commands in a picture's tab: zoom acts on the picture; there is nothing to
    /// edit, save or export. True when nothing is left to do.
    pub fn picture_menu(&self, id: TabId, menu: &str) -> bool {
        if !self.is_picture(id) {
            return false;
        }
        match menu {
            "zoom-in" | "zoom-out" | "zoom-reset" => {
                self.shell(id, &format!("pictureCommand({})", script_string(menu)));
                true
            }
            "close" | "open-folder" | "quick-open" | "command-palette" | "settings"
            | "show-files" | "toggle-sidebar" | "find-in-folder" | "editor:undo"
            | "editor:redo" | "word-count" | "compact" | "paste-plain" => false,
            _ => true,
        }
    }
}
