//! The welcome page: what a window shows when Lino opens with nothing to open, and from
//! Window ▸ Welcome to Lino…. It starts a document, opens a file or folder or a recent
//! one, offers drafts to recover, and shows whether Lino opens Markdown files from
//! Finder. The page draws it over the tab's untouched new document; its buttons use the
//! same messages as the menus.
use crate::{
    host::{Host, Initial, Placement, TabId},
    UserEvent,
};
use serde_json::{json, Value};
use std::path::Path;

/// How many recent files and folders the page lists.
const RECENT_FILES: usize = 8;
const RECENT_FOLDERS: usize = 5;

/// A path as people read it: the home folder as `~`.
fn readable(path: &Path) -> String {
    match dirs::home_dir().and_then(|home| path.strip_prefix(home).ok().map(Path::to_owned)) {
        Some(relative) if relative.as_os_str().is_empty() => "~".into(),
        Some(relative) => format!("~/{}", relative.display()),
        None => path.display().to_string(),
    }
}

fn name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

impl Host {
    /// Sends the welcome page to a tab, which shows it until a document or folder opens.
    pub fn show_welcome(&self, id: TabId) {
        let navigation = self.runtime.navigation().ok();
        let files: Vec<Value> = navigation
            .iter()
            .flat_map(|snapshot| snapshot.recent.iter())
            .map(Path::new)
            .filter(|path| path.is_file())
            .take(RECENT_FILES)
            .map(|path| {
                json!({
                    "path": path,
                    "name": name(path),
                    "folder": path.parent().map(readable).unwrap_or_default(),
                })
            })
            .collect();
        let folders: Vec<Value> = navigation
            .iter()
            .flat_map(|snapshot| snapshot.values.locations.iter())
            .map(Path::new)
            .filter(|path| path.is_dir())
            .take(RECENT_FOLDERS)
            .map(|path| json!({ "path": path, "name": name(path), "folder": readable(path) }))
            .collect();
        let welcome = json!({
            "files": files,
            "folders": folders,
            "drafts": self.drafts().len(),
            "defaultApp": default_app::status(),
        });
        self.shell(id, &format!("welcome({welcome})"));
    }
    /// Window ▸ Welcome to Lino…: over the active tab when it holds an untouched new
    /// document, else in a new tab.
    pub fn open_welcome(&mut self, origin: Option<TabId>) {
        let untouched = origin.filter(|id| {
            self.tabs.get(id).is_some_and(|doc| {
                doc.editor_ready
                    && doc.reading.is_none()
                    && !doc.library
                    && doc.picture.is_none()
                    && !doc.document.has_file
                    && !doc.document.dirty
            })
        });
        match untouched {
            Some(id) => self.show_welcome(id),
            None => self.pending.push((Placement::Tab, Initial::Welcome)),
        }
    }
    /// The page's own action: making Lino the app that opens Markdown files.
    pub fn welcome_message(&mut self, id: TabId, message: &Value) {
        if message["action"] != json!("make-default") {
            return;
        }
        let proxy = self.proxy.clone();
        default_app::make_default(move |result| {
            let _ = proxy.send_event(UserEvent::DefaultApp(id, result));
        });
    }
    /// macOS answered: the page shows the new state, or why it did not change.
    pub fn default_app_changed(&mut self, id: TabId, result: Result<(), String>) {
        if let Err(error) = result {
            eprintln!("default app: {error}");
            let message = self.text(
                "setup.defaultFailed",
                "macOS did not change the default app. Try again, or select Lino in Finder → Get Info → Open with → Change All.",
                &[],
            );
            self.report(id, &message);
        }
        self.show_welcome(id);
    }
}

/// Which app opens Markdown files from Finder. Only the released app (`dev.lino.desktop`)
/// can be chosen: Lino Dev claims no file types.
#[cfg(target_os = "macos")]
mod default_app {
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSBundle, NSError, NSString};
    use objc2_uniform_type_identifiers::UTType;

    const RELEASED: &str = "dev.lino.desktop";

    fn markdown() -> Option<Retained<UTType>> {
        UTType::typeWithIdentifier(&NSString::from_str("net.daringfireball.markdown"))
    }
    /// This copy, when it is the released app.
    fn released() -> Option<Retained<NSBundle>> {
        let bundle = NSBundle::mainBundle();
        (bundle.bundleIdentifier()?.to_string() == RELEASED).then_some(bundle)
    }
    /// Whether this copy opens Markdown files; none when it cannot be chosen.
    pub fn status() -> Option<bool> {
        let bundle = released()?;
        let markdown = markdown()?;
        let current = NSWorkspace::sharedWorkspace().URLForApplicationToOpenContentType(&markdown);
        let path = |url: &objc2_foundation::NSURL| url.path().map(|path| path.to_string());
        Some(current.is_some_and(|url| path(&url) == path(&bundle.bundleURL())))
    }
    pub fn make_default(done: impl Fn(Result<(), String>) + 'static) {
        let (Some(bundle), Some(markdown)) = (released(), markdown()) else {
            return done(Err(
                "This copy of Lino cannot open files from Finder.".into()
            ));
        };
        let finished = RcBlock::new(move |error: *mut NSError| {
            // SAFETY: AppKit passes a valid error or null.
            match unsafe { error.as_ref() } {
                Some(error) => done(Err(error.localizedDescription().to_string())),
                None => done(Ok(())),
            }
        });
        NSWorkspace::sharedWorkspace()
            .setDefaultApplicationAtURL_toOpenContentType_completionHandler(
                &bundle.bundleURL(),
                &markdown,
                Some(&finished),
            );
    }
}

#[cfg(not(target_os = "macos"))]
mod default_app {
    pub fn status() -> Option<bool> {
        None
    }
    pub fn make_default(done: impl Fn(Result<(), String>) + 'static) {
        done(Err(
            "Choosing the default app is not available on this platform yet.".into(),
        ));
    }
}
