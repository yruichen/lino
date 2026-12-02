//! My Library: the user's own `.bib` of references, opened from File ▸ My Library, the
//! Dock menu, the command palette or Settings. Settings keep only its path; the file is
//! an ordinary document the user can see, back up, sync and open in other tools. The
//! first use creates `Documents/Lino/library.bib` or adopts a `.bib` the user picks.
use crate::host::{Host, TabId};
use std::path::{Path, PathBuf};

/// Where a new library goes: a Lino folder in the user's documents.
fn default_library() -> Option<PathBuf> {
    Some(dirs::document_dir()?.join("Lino").join("library.bib"))
}

impl Host {
    /// Opens My Library, or sets it up first when there is none or it has gone missing.
    pub fn my_library(&mut self, origin: Option<TabId>) {
        let saved = PathBuf::from(&self.preferences.values.library_path);
        if saved.is_file() {
            return self.open_chosen(origin, saved);
        }
        let description = if saved.as_os_str().is_empty() {
            self.text(
                "library.intro",
                "My Library is a BibTeX file of your references, kept like any other document: you can back it up, sync it and open it in other apps. Lino can create one in Documents ▸ Lino, or use a .bib file you already have.",
                &[],
            )
        } else {
            self.text(
                "library.missing",
                "My Library can't be found at %@. It may have been moved, renamed or deleted.",
                &[&saved.to_string_lossy()],
            )
        };
        self.set_up_library(origin, description);
    }
    /// Settings' Change: create a new library or choose another file.
    pub fn change_library(&mut self, id: TabId) {
        let description = self.text(
            "library.change",
            "Create a new library in Documents ▸ Lino, or choose another .bib file. The current file stays where it is.",
            &[],
        );
        self.set_up_library(Some(id), description);
    }
    pub fn reveal_library(&self) {
        let path = Path::new(&self.preferences.values.library_path);
        if path.is_file() {
            crate::files::open_externally(path, true);
        }
    }

    fn set_up_library(&mut self, origin: Option<TabId>, description: String) {
        let created = default_library();
        let create = self.text("library.create", "Create Library", &[]);
        let choose = self.text("library.choose", "Choose File…", &[]);
        let cancel = self.text("button.cancel", "Cancel", &[]);
        let window = origin
            .and_then(|id| self.tabs.get(&id))
            .map(|doc| doc.window.clone());
        let dialog = rfd::MessageDialog::new()
            .set_title(self.text("library.title", "My Library", &[]))
            .set_description(description);
        let dialog = match &window {
            Some(window) => dialog.set_parent(window.as_ref()),
            None => dialog,
        };
        // Without a documents folder there is nowhere to create one; only choosing remains.
        let answer = match &created {
            Some(_) => dialog
                .set_buttons(rfd::MessageButtons::YesNoCancelCustom(
                    create.clone(),
                    choose.clone(),
                    cancel,
                ))
                .show(),
            None => dialog
                .set_buttons(rfd::MessageButtons::OkCancelCustom(choose.clone(), cancel))
                .show(),
        };
        let path = match answer {
            rfd::MessageDialogResult::Custom(label) if label == create => {
                let Some(path) = created else { return };
                if let Err(error) = lino_runtime::library::create(&path) {
                    return self.report(origin.unwrap_or_default(), &error.message);
                }
                path
            }
            rfd::MessageDialogResult::Custom(label) if label == choose => {
                match self.pick_library(window.as_deref()) {
                    Some(path) => path,
                    None => return,
                }
            }
            _ => return,
        };
        let mut values = self.preferences.values.clone();
        values.library_path = path.to_string_lossy().into_owned();
        // Without a window the change has no tab to report to; a dialog stands alone.
        self.set_preferences(origin.unwrap_or_default(), values);
        if self.preferences.values.library_path == path.to_string_lossy() {
            self.open_chosen(origin, path);
        }
    }

    /// A `.bib` the user picks. One a reference manager keeps rewriting is used only after
    /// the user hears that edits belong in that manager.
    fn pick_library(&self, window: Option<&tao::window::Window>) -> Option<PathBuf> {
        let dialog = rfd::FileDialog::new().add_filter("BibTeX", &["bib"]);
        let dialog = match default_library().as_deref().and_then(Path::parent) {
            Some(folder) if folder.is_dir() => dialog.set_directory(folder),
            _ => dialog.set_directory(dirs::document_dir().unwrap_or_default()),
        };
        let path = match window {
            Some(window) => dialog.set_parent(window).pick_file(),
            None => dialog.pick_file(),
        }?;
        let Some(keeper) = lino_runtime::library::keeper(&path) else {
            return Some(path);
        };
        let keep = self.text("library.useFile", "Use This File", &[]);
        let dialog = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title(self.text("library.title", "My Library", &[]))
            .set_description(self.text(
                "library.kept",
                "%@ keeps this file up to date and will replace changes made in Lino the next time it exports. Add and edit references in %@, and cite them from Lino.",
                &[keeper.name(), keeper.name()],
            ))
            .set_buttons(rfd::MessageButtons::OkCancelCustom(
                keep.clone(),
                self.text("button.cancel", "Cancel", &[]),
            ));
        let dialog = match window {
            Some(window) => dialog.set_parent(window),
            None => dialog,
        };
        matches!(dialog.show(), rfd::MessageDialogResult::Custom(label) if label == keep)
            .then_some(path)
    }
}
