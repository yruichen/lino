//! Images, links and appearance files the editor asks the host for. The runtime decides
//! where images live and what a document may read; this host adds dialogs, the clipboard
//! and the file manager.
use crate::host::TabId;
use crate::{
    files::open_externally,
    host::{script_string, Host},
};
use lino_protocol::ThemeDefinition;
use lino_runtime::pictures::{viewable, PICTURE_EXTENSIONS};
use serde_json::{json, Value};
use std::{io::Cursor, path::Path, path::PathBuf};

/// The page a link's `#page=N` names, as a note's quotes write it.
fn request_link_page(link: &str) -> Option<u32> {
    link.split_once('#')
        .and_then(|(_, fragment)| lino_runtime::reading::linked_page(fragment))
}

fn clipboard_png() -> Result<Vec<u8>, String> {
    let image = arboard::Clipboard::new()
        .and_then(|mut clipboard| clipboard.get_image())
        .map_err(|_| "The clipboard has no image.".to_string())?;
    let buffer = image::RgbaImage::from_raw(
        image.width as u32,
        image.height as u32,
        image.bytes.into_owned(),
    )
    .ok_or("The clipboard image cannot be read.")?;
    let mut png = Cursor::new(Vec::new());
    buffer
        .write_to(&mut png, image::ImageFormat::Png)
        .map_err(|error| error.to_string())?;
    Ok(png.into_inner())
}

pub fn copy_image_to_clipboard(bytes: &[u8]) -> Result<(), String> {
    let decoded = image::load_from_memory(bytes)
        .map_err(|_| "This image cannot be copied.".to_string())?
        .to_rgba8();
    let (width, height) = decoded.dimensions();
    arboard::Clipboard::new()
        .and_then(|mut clipboard| {
            clipboard.set_image(arboard::ImageData {
                width: width as usize,
                height: height as usize,
                bytes: decoded.into_raw().into(),
            })
        })
        .map_err(|error| error.to_string())
}

impl Host {
    fn window_ref(&self, id: TabId) -> Option<&tao::window::Window> {
        self.tabs.get(&id).map(|doc| doc.window.as_ref())
    }
    fn pick_image(&self, id: TabId) -> Option<PathBuf> {
        let dialog = rfd::FileDialog::new().add_filter("Images", PICTURE_EXTENSIONS);
        match self.window_ref(id) {
            Some(window) => dialog.set_parent(window).pick_file(),
            None => dialog.pick_file(),
        }
    }
    fn save_file(&self, id: TabId, name: &str, filter: (&str, &[&str])) -> Option<PathBuf> {
        let dialog = rfd::FileDialog::new()
            .add_filter(filter.0, filter.1)
            .set_file_name(name);
        match self.window_ref(id) {
            Some(window) => dialog.set_parent(window).save_file(),
            None => dialog.save_file(),
        }
    }

    /// Where note links look: the window's folder, or else the saved document's own folder.
    pub(crate) fn notes_folder(
        &self,
        id: TabId,
        session: &str,
    ) -> Result<Option<std::sync::Arc<lino_runtime::workspace::WorkspaceRuntime>>, String> {
        if let Some(folder) = self.folder(id) {
            return Ok(Some(folder));
        }
        let path = self
            .runtime
            .document_path(session)
            .map_err(|error| error.message)?;
        let Some(directory) = path.as_deref().map(Path::new).and_then(Path::parent) else {
            return Ok(None);
        };
        lino_runtime::workspace::WorkspaceRuntime::open(directory)
            .map(|folder| Some(std::sync::Arc::new(folder)))
            .map_err(|error| error.message)
    }
    /// The work for a request about the folder, checked on the window thread and run off it:
    /// `open-note` finds `[[Name]]` beside this document first, then anywhere in the
    /// folder, and makes it when it is nowhere; `list-notes` lists the notes a `[[` link
    /// can name, as paths from the folder; `list-citations` lists the entries an `@` can.
    #[allow(clippy::type_complexity)]
    fn note_job(
        &self,
        id: TabId,
        message: &Value,
        operation: &str,
        payload: &str,
    ) -> Result<Box<dyn FnOnce() -> Result<Option<String>, String> + Send>, String> {
        let doc = self.tabs.get(&id).ok_or("The window has closed.")?;
        let session = doc
            .document
            .session
            .clone()
            .filter(|session| message["sessionId"].as_str() == Some(session.as_str()))
            .ok_or("This belongs to a document that is no longer open.")?;
        if operation == "list-citations" {
            let named: Vec<String> = serde_json::from_str(payload).unwrap_or_default();
            let runtime = self.runtime.clone();
            return Ok(Box::new(move || {
                let list = runtime
                    .markdown_citations(&session, &named)
                    .map_err(|error| error.message)?;
                serde_json::to_string(&list)
                    .map(Some)
                    .map_err(|error| error.to_string())
            }));
        }
        let folder = self.notes_folder(id, &session)?;
        if operation == "list-notes" {
            return Ok(Box::new(move || {
                let notes = match folder {
                    Some(folder) => folder.notes().map_err(|error| error.message)?.0,
                    None => Vec::new(),
                };
                serde_json::to_string(&notes)
                    .map(Some)
                    .map_err(|error| error.to_string())
            }));
        }
        let name = payload
            .split('#')
            .next()
            .unwrap_or_default()
            .trim()
            .to_owned();
        if lino_runtime::workspace::note_key(&name).is_none() {
            return Err("This note link has no name.".into());
        }
        let file = message["fileRef"].as_str();
        if doc.document.has_file {
            let stem = lino_runtime::workspace::note_stem(&name);
            for extension in lino_runtime::workspace::NOTE_EXTENSIONS {
                // Link sources are percent-decoded once; a name is literal.
                let source = format!("{}.{extension}", stem.replace('%', "%25"));
                if let Ok(path) = self.runtime.document_link_path(&session, file, &source) {
                    if Path::new(&path).is_file() {
                        return Ok(Box::new(move || Ok(Some(format!("open:{path}")))));
                    }
                }
            }
        }
        // A note that isn't there yet is made beside this document, or at the top of the
        // open folder when the document isn't saved, the way note apps do.
        let base = if doc.document.has_file {
            self.runtime
                .document_path(&session)
                .ok()
                .flatten()
                .and_then(|path| Path::new(&path).parent().map(Path::to_path_buf))
        } else {
            self.folder(id).map(|folder| PathBuf::from(folder.root()))
        };
        let Some(base) = base else {
            return Err(
                "Save the document or open its folder first, so its note links can be found."
                    .to_owned(),
            );
        };
        Ok(Box::new(move || {
            let found = folder
                .map(|folder| folder.find_note(&name))
                .transpose()
                .map_err(|error| error.message)?
                .flatten();
            let path = match found {
                Some(path) => path,
                None => lino_runtime::workspace::create_note(&base, &name)
                    .map_err(|error| format!("The note “{name}” couldn't be made: {error}"))?
                    .to_string_lossy()
                    .into_owned(),
            };
            Ok(Some(format!("open:{path}")))
        }))
    }
    /// One resource request from the editor, answered with `receiveAsset(id, value, error)`.
    pub fn asset_operation(&mut self, id: TabId, message: &Value) {
        let request = message["requestId"].as_str().unwrap_or_default().to_owned();
        let operation = message["operation"].as_str().unwrap_or_default();
        let payload = message["payload"].as_str().unwrap_or_default().to_owned();
        let file_ref = message["fileRef"].as_str().map(str::to_owned);
        let file = file_ref.as_deref();
        // Note links and citations walk the folder, which can take a while: off the window
        // thread.
        if matches!(operation, "open-note" | "list-notes" | "list-citations") {
            match self.note_job(id, message, operation, &payload) {
                Ok(job) => {
                    let proxy = self.proxy.clone();
                    std::thread::spawn(move || {
                        let _ =
                            proxy.send_event(crate::UserEvent::Asset(id, request, payload, job()));
                    });
                }
                Err(error) => self.answer_asset(id, &request, &payload, Err(error)),
            }
            return;
        }
        let result = (|| -> Result<Option<String>, String> {
            let doc = self.tabs.get(&id).ok_or("The window has closed.")?;
            let session = doc
                .document
                .session
                .clone()
                .filter(|session| message["sessionId"].as_str() == Some(session.as_str()))
                .ok_or("This belongs to a document that is no longer open.")?;
            let copying = self.preferences.values.image_insertion == "copy";
            let needs_file = || {
                if copying && !doc.document.has_file {
                    Err(
                        "Save the document first, so the image can be copied next to it."
                            .to_string(),
                    )
                } else {
                    Ok(())
                }
            };
            let runtime = &self.runtime;
            match operation {
                "copy-save-images" => {
                    let request =
                        serde_json::from_str(&payload).map_err(|error| error.to_string())?;
                    runtime
                        .copy_save_images(&session, file, request)
                        .map_err(|error| error.message)?;
                    Ok(Some("copied".into()))
                }
                "open-link" => {
                    let lower = payload.to_lowercase();
                    if ["http://", "https://", "mailto:"]
                        .iter()
                        .any(|scheme| lower.starts_with(scheme))
                    {
                        open_externally(Path::new(&payload), false);
                        return Ok(Some("requested".into()));
                    }
                    let target = payload.split('#').next().unwrap_or_default();
                    let path = runtime
                        .document_link_path(&session, file, target)
                        .map_err(|error| error.message)?;
                    Ok(Some(format!("open:{path}")))
                }
                "import-figure" => {
                    let main = doc
                        .project
                        .as_ref()
                        .and_then(|project| project.main.clone());
                    runtime
                        .import_figure(&session, file, Path::new(&payload), main.as_deref())
                        .map(Some)
                        .map_err(|error| error.message)
                }
                "import-image-path" => {
                    needs_file()?;
                    runtime
                        .import_image_file(&session, file, Path::new(&payload))
                        .map(Some)
                        .map_err(|error| error.message)
                }
                "import-file" => {
                    needs_file()?;
                    match self.pick_image(id) {
                        Some(path) => runtime
                            .import_image_file(&session, file, &path)
                            .map(Some)
                            .map_err(|error| error.message),
                        None => Ok(None),
                    }
                }
                "paste-image" => {
                    needs_file()?;
                    let png = clipboard_png()?;
                    if copying {
                        return runtime
                            .import_image(&session, file, "image.png", &png)
                            .map(Some)
                            .map_err(|error| error.message);
                    }
                    let Some(path) = self.save_file(id, "Image.png", ("PNG image", &["png"]))
                    else {
                        return Ok(None);
                    };
                    std::fs::write(&path, &png).map_err(|error| error.to_string())?;
                    runtime
                        .import_image_file(&session, file, &path)
                        .map(Some)
                        .map_err(|error| error.message)
                }
                "reveal-image" => {
                    let path = runtime
                        .image_path(&session, file, &payload)
                        .map_err(|error| error.message)?;
                    open_externally(Path::new(&path), true);
                    Ok(Some("revealed".into()))
                }
                "copy-image" => {
                    let image = runtime
                        .read_image(&session, file, &payload)
                        .map_err(|error| error.message)?;
                    copy_image_to_clipboard(&image.bytes)?;
                    Ok(Some("copied".into()))
                }
                "list-versions" => {
                    let versions = runtime.versions(&session).map_err(|error| error.message)?;
                    serde_json::to_string(&versions)
                        .map(Some)
                        .map_err(|error| error.to_string())
                }
                "read-version" => {
                    let saved = payload
                        .parse::<u64>()
                        .map_err(|_| "This is not a saved version.".to_string())?;
                    runtime
                        .read_version(&session, saved)
                        .map(Some)
                        .map_err(|error| error.message)
                }
                "save-svg" => {
                    if payload.len() > 4 * 1024 * 1024 || !payload.contains("<svg") {
                        return Err("This is not a diagram image.".into());
                    }
                    let Some(path) = self.save_file(id, "diagram.svg", ("SVG image", &["svg"]))
                    else {
                        return Ok(None);
                    };
                    std::fs::write(&path, &payload).map_err(|error| error.to_string())?;
                    Ok(path
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned()))
                }
                _ => Err("Unknown resource request.".into()),
            }
        })();
        self.answer_asset(id, &request, &payload, result);
    }
    /// Answers a resource request with `receiveAsset(id, value, error)`; a link to another
    /// document opens it after answering, the way a click would.
    pub fn answer_asset(
        &mut self,
        id: TabId,
        request: &str,
        payload: &str,
        result: Result<Option<String>, String>,
    ) {
        let (value, open) = match &result {
            Ok(Some(value)) if value.starts_with("open:") => {
                (Some("requested".to_owned()), Some(value[5..].to_owned()))
            }
            Ok(value) => (value.clone(), None),
            Err(_) => (None, None),
        };
        self.eval(
            id,
            &format!(
                "window.lino.receiveAsset({}, {}, {})",
                script_string(request),
                value
                    .as_deref()
                    .map(script_string)
                    .unwrap_or_else(|| "null".into()),
                result
                    .err()
                    .as_deref()
                    .map(script_string)
                    .unwrap_or_else(|| "null".into()),
            ),
        );
        if let Some(path) = open {
            let path = PathBuf::from(path);
            // A quote's link opens its PDF at the page it names.
            if lino_runtime::reading::readable(&path) {
                let page = request_link_page(payload);
                return self.open_reading_at(path, false, page);
            }
            self.open_path(Some(id), path);
        }
    }

    /// Files dropped on a window: pictures go into the document where they land, or open
    /// where there is none to take them; documents open as if chosen in the sidebar. The
    /// Papers tab takes PDFs and `.bib` files into the library.
    pub fn drop_files(&mut self, id: TabId, paths: Vec<PathBuf>, position: (i32, i32)) {
        let paths = if self.is_library(id) {
            self.drop_on_library(id, paths)
        } else {
            paths
        };
        let scale = self
            .window_ref(id)
            .map(|window| window.scale_factor())
            .unwrap_or(1.0);
        let (images, documents): (Vec<_>, Vec<_>) =
            paths.into_iter().partition(|path| viewable(path));
        for path in documents {
            self.open_path(Some(id), path);
        }
        if images.is_empty() {
            return;
        }
        // A picture, the papers or a PDF without its note.
        if self
            .tabs
            .get(&id)
            .is_some_and(|tab| tab.document.session.is_none())
        {
            for path in images {
                self.open_picture(path, false);
            }
            return;
        }
        let x = position.0 as f64 / scale;
        let y = position.1 as f64 / scale;
        let paths: Vec<String> = images
            .iter()
            .take(32)
            .map(|path| path.to_string_lossy().into_owned())
            .collect();
        self.call(
            id,
            "prepareImageDrop",
            vec![json!(x), json!(y)],
            move |host, id, result| {
                if result.as_ref().ok() == Some(&json!(true)) {
                    host.call(
                        id,
                        "commitImageDrop",
                        vec![json!(paths)],
                        |host, id, result| {
                            if let Err(error) = result {
                                host.report(id, &error);
                            }
                        },
                    );
                }
            },
        );
    }

    // MARK: Appearance files

    pub fn choose_background(&mut self, id: TabId, remove: bool) {
        let path = if remove {
            String::new()
        } else {
            match self.pick_image(id) {
                Some(path) => path.to_string_lossy().into_owned(),
                None => return,
            }
        };
        let mut values = self.preferences.values.clone();
        values.background_image = path;
        self.set_preferences(id, values);
    }
    pub fn import_theme(&mut self, id: TabId) {
        let dialog = rfd::FileDialog::new().add_filter("Lino theme", &["json"]);
        let Some(path) = (match self.window_ref(id) {
            Some(window) => dialog.set_parent(window).pick_file(),
            None => dialog.pick_file(),
        }) else {
            return;
        };
        let theme = std::fs::read(&path)
            .map_err(|error| error.to_string())
            .and_then(|bytes| {
                serde_json::from_slice::<ThemeDefinition>(&bytes)
                    .map_err(|_| "This file is not a Lino theme.".to_string())
            });
        match theme {
            Ok(theme) => {
                let mut values = self.preferences.values.clone();
                values
                    .custom_themes
                    .retain(|existing| existing.id != theme.id);
                values.theme_family = theme.id.clone();
                values.custom_themes.push(theme);
                self.set_preferences(id, values);
            }
            Err(error) => self.report(id, &error),
        }
    }
    pub fn export_theme(&mut self, id: TabId) {
        let values = &self.preferences.values;
        let builtins: Vec<Value> = serde_json::from_str(crate::theme::CATALOG).unwrap_or_default();
        let theme = values
            .custom_themes
            .iter()
            .find(|theme| theme.id == values.theme_family)
            .and_then(|theme| serde_json::to_value(theme).ok())
            .or_else(|| {
                builtins
                    .into_iter()
                    .find(|theme| theme["id"] == values.theme_family.as_str())
            });
        let Some(theme) = theme else {
            return;
        };
        let name = format!("{}.json", theme["id"].as_str().unwrap_or("theme"));
        if let Some(path) = self.save_file(id, &name, ("Lino theme", &["json"])) {
            let bytes = serde_json::to_vec_pretty(&theme).unwrap_or_default();
            if let Err(error) = std::fs::write(path, bytes) {
                self.report(id, &error.to_string());
            }
        }
    }
}
