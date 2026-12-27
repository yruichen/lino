//! LaTeX projects: the main file a source belongs to and what that main file brings in,
//! read from the folder with open documents' unsaved text in place. Readings of files on
//! disk are kept by size and time, so a refresh rescans only what changed.
use crate::{
    dispatch::{document_error, error, storage_error},
    DocumentRuntime,
};
use lino_adapters::project_files::{self, Stamp};
use lino_application::projects::{
    bib_entries, scan, walk, BibEntry, FileRole, ProjectSources, SourceFacts,
};
use lino_document::{SessionId, Snapshot};
use lino_protocol::{
    ErrorCode, LatexCitation, LatexFileRole, LatexIncludedText, LatexMainReason, LatexProjectFile,
    LatexProjectLabel, LatexProjectSection, LatexProjectView, WireError,
};
use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
};

/// Readings kept at most; past it the cache starts over.
const MAX_CACHED: usize = 8192;

#[derive(Default)]
pub(crate) struct SourceCache {
    sources: HashMap<PathBuf, (Stamp, Arc<SourceFacts>)>,
    bibliographies: HashMap<PathBuf, (Stamp, Arc<Vec<BibEntry>>)>,
}

/// A LaTeX document's project.
pub struct LatexProject {
    /// The folder the view's paths are relative to: the main file's, or the document's
    /// own while a main file must be chosen.
    pub folder: PathBuf,
    /// The file a compile typesets; none while one must be chosen.
    pub main: Option<PathBuf>,
    /// The main files to choose from, in the order the view lists them.
    pub candidates: Vec<PathBuf>,
    pub view: LatexProjectView,
}

/// `path` relative to `folder`, with `/`, when it is inside.
pub(crate) fn relative(folder: &Path, path: &Path) -> Option<String> {
    let parts = path
        .strip_prefix(folder)
        .ok()?
        .components()
        .map(|part| match part {
            Component::Normal(name) => Some(name.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Option<Vec<_>>>()?;
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// `path` as seen from `folder`, climbing with `..` when it is elsewhere.
fn seen_from(folder: &Path, path: &Path) -> String {
    let common = folder
        .ancestors()
        .find(|ancestor| path.starts_with(ancestor))
        .unwrap_or(Path::new(""));
    let up = folder.components().count() - common.components().count();
    let rest = relative(common, path).unwrap_or_default();
    format!("{}{rest}", "../".repeat(up))
}

/// Reads a project folder, preferring open documents' text to what is saved.
struct Reader<'a> {
    folder: PathBuf,
    open: &'a HashMap<PathBuf, Snapshot>,
    cache: &'a Mutex<SourceCache>,
}

impl Reader<'_> {
    fn facts_at(&self, path: &Path) -> Option<Arc<SourceFacts>> {
        if let Some(text) = self.open.get(path) {
            return Some(Arc::new(scan(text.text())));
        }
        let current = project_files::stamp(path)?;
        if let Some((_, facts)) = self.cache.lock().ok().and_then(|cache| {
            cache
                .sources
                .get(path)
                .filter(|(stamp, _)| *stamp == current)
                .cloned()
        }) {
            return Some(facts);
        }
        let (stamp, text) = project_files::read_text(path)?;
        let facts = Arc::new(scan(&text));
        if let Ok(mut cache) = self.cache.lock() {
            if cache.sources.len() >= MAX_CACHED {
                cache.sources.clear();
            }
            cache
                .sources
                .insert(path.to_path_buf(), (stamp, facts.clone()));
        }
        Some(facts)
    }

    /// A file's text, unsaved changes included.
    fn text_at(&self, path: &Path) -> String {
        match self.open.get(path) {
            Some(snapshot) => snapshot.text().to_string(),
            None => project_files::read_text(path)
                .map(|(_, text)| text)
                .unwrap_or_default(),
        }
    }

    /// A file's text up to `\begin{document}`, where a preamble defines its macros.
    fn preamble_at(&self, path: &Path) -> String {
        let text = self.text_at(path);
        match text.find("\\begin{document}") {
            Some(end) => text[..end].to_string(),
            None => String::new(),
        }
    }

    fn entries_at(&self, path: &Path) -> Arc<Vec<BibEntry>> {
        if let Some(text) = self.open.get(path) {
            return Arc::new(bib_entries(text.text()));
        }
        let Some(current) = project_files::stamp(path) else {
            return Arc::default();
        };
        if let Some((_, entries)) = self.cache.lock().ok().and_then(|cache| {
            cache
                .bibliographies
                .get(path)
                .filter(|(stamp, _)| *stamp == current)
                .cloned()
        }) {
            return entries;
        }
        let Some((stamp, text)) = project_files::read_text(path) else {
            return Arc::default();
        };
        let entries = Arc::new(bib_entries(&text));
        if let Ok(mut cache) = self.cache.lock() {
            if cache.bibliographies.len() >= MAX_CACHED {
                cache.bibliographies.clear();
            }
            cache
                .bibliographies
                .insert(path.to_path_buf(), (stamp, entries.clone()));
        }
        entries
    }
}

impl ProjectSources for Reader<'_> {
    fn facts(&mut self, path: &str) -> Option<Arc<SourceFacts>> {
        self.facts_at(&self.folder.join(path))
    }
    fn exists(&mut self, path: &str) -> bool {
        let path = self.folder.join(path);
        self.open.contains_key(&path) || project_files::stamp(&path).is_some()
    }
}

impl DocumentRuntime {
    /// Open documents under `folder`, with their text now.
    pub(crate) fn open_texts(
        &self,
        folder: &Path,
    ) -> Result<Vec<(PathBuf, SessionId, Snapshot)>, WireError> {
        let paths = self.resources.registered_paths().map_err(storage_error)?;
        let documents = self.lock()?;
        let mut found = Vec::new();
        for (file, path) in paths {
            if !path.starts_with(folder) {
                continue;
            }
            if let Some(session) = documents.file_session(file) {
                let info = documents.info(session).map_err(document_error)?;
                found.push((path, session, info.snapshot));
            }
        }
        Ok(found)
    }

    /// The project of the LaTeX file at `document`. Its main file is the one its
    /// `% !TEX root` names, else the one the user chose that reads it, else the document
    /// itself when it has `\documentclass`, else the main file nearby that reads it:
    /// looked for in the document's folder and those above it, up to `boundary` (the
    /// folder the sidebar shows) or one level up without one.
    pub fn latex_project(
        &self,
        document: &Path,
        boundary: Option<&Path>,
    ) -> Result<LatexProject, WireError> {
        let document = document
            .canonicalize()
            .map_err(|failure| error(ErrorCode::NotFound, &failure.to_string(), false))?;
        let home = document
            .parent()
            .ok_or_else(|| {
                error(
                    ErrorCode::InvalidMessage,
                    "The document has no folder",
                    false,
                )
            })?
            .to_path_buf();
        let top = boundary
            .and_then(|boundary| boundary.canonicalize().ok())
            .filter(|boundary| home.starts_with(boundary))
            .unwrap_or_else(|| home.parent().unwrap_or(&home).to_path_buf());
        let open: HashMap<PathBuf, Snapshot> = self
            .open_texts(&top)?
            .into_iter()
            .map(|(path, _, text)| (path, text))
            .collect();
        let cache = &self.latex_sources;
        let reader = |folder: &Path| Reader {
            folder: folder.to_path_buf(),
            open: &open,
            cache,
        };
        let reads = |main: &Path| {
            let Some(folder) = main.parent() else {
                return false;
            };
            match (relative(folder, main), relative(folder, &document)) {
                (Some(main), Some(source)) => walk(&main, &mut reader(folder)).reads(&source),
                _ => false,
            }
        };
        let own = reader(&home).facts_at(&document).unwrap_or_default();

        let mut found = own.root_comment.as_ref().and_then(|named| {
            let path = home.join(named).canonicalize().ok()?;
            project_files::stamp(&path).map(|_| (path, LatexMainReason::Comment))
        });
        if found.is_none() {
            found = self
                .navigation()?
                .values
                .latex_main_files
                .iter()
                .map(PathBuf::from)
                .find(|main| {
                    *main == document
                        || main
                            .parent()
                            .is_some_and(|folder| document.starts_with(folder))
                            && project_files::stamp(main).is_some()
                            && reads(main)
                })
                .map(|main| (main, LatexMainReason::Chosen));
        }
        if found.is_none() && own.document_class {
            found = Some((document.clone(), LatexMainReason::Itself));
        }
        let mut candidates = Vec::new();
        if found.is_none() {
            // The nearest folder with a main file that reads the document decides.
            for folder in home
                .ancestors()
                .take_while(|folder| folder.starts_with(&top))
            {
                candidates = project_files::tex_files(folder)
                    .into_iter()
                    .filter(|path| {
                        *path != document
                            && reader(folder)
                                .facts_at(path)
                                .is_some_and(|facts| facts.document_class)
                            && reads(path)
                    })
                    .collect();
                if !candidates.is_empty() {
                    break;
                }
            }
            found = match candidates.as_slice() {
                [] => Some((document.clone(), LatexMainReason::Alone)),
                [only] => Some((only.clone(), LatexMainReason::Found)),
                _ => None,
            };
        }
        let (main, reason) = match found {
            Some((main, reason)) => (Some(main), reason),
            None => (None, LatexMainReason::Choice),
        };
        if reason != LatexMainReason::Choice {
            candidates.clear();
        }

        // While a main file must be chosen, the document shows its own structure.
        let head = main.clone().unwrap_or_else(|| document.clone());
        let folder = head.parent().unwrap_or(&home).to_path_buf();
        let head_name = relative(&folder, &head).unwrap_or_default();
        let project = reader(&folder);
        let graph = walk(&head_name, &mut reader(&folder));
        let cited: std::collections::HashSet<String> =
            graph.cited.iter().map(|key| key.to_lowercase()).collect();
        let citations: Vec<LatexCitation> = graph
            .files
            .iter()
            .filter(|file| file.role == FileRole::Bibliography && !file.missing)
            .flat_map(|file| {
                project
                    .entries_at(&folder.join(&file.path))
                    .iter()
                    .map(|entry| LatexCitation {
                        cited: cited.contains(&entry.key.to_lowercase()),
                        ..citation(entry, file.path.clone())
                    })
                    .collect::<Vec<_>>()
            })
            .collect();
        let library = self.library_citations(&folder, &graph, &citations);
        let preamble = match &main {
            Some(main) if *main != document => project.preamble_at(main),
            _ => String::new(),
        };
        let included = match &main {
            Some(main) if *main == document => graph
                .files
                .iter()
                .filter(|file| file.role == FileRole::Source && !file.missing)
                .map(|file| LatexIncludedText {
                    path: file.path.clone(),
                    text: project.text_at(&folder.join(&file.path)),
                })
                .collect(),
            _ => Vec::new(),
        };
        let view = LatexProjectView {
            main: main.as_ref().and_then(|main| relative(&folder, main)),
            reason,
            candidates: candidates
                .iter()
                .map(|candidate| seen_from(&folder, candidate))
                .collect(),
            current: relative(&folder, &document).unwrap_or_else(|| seen_from(&folder, &document)),
            files: graph
                .files
                .iter()
                .map(|file| LatexProjectFile {
                    path: file.path.clone(),
                    role: match file.role {
                        FileRole::Main => LatexFileRole::Main,
                        FileRole::Source => LatexFileRole::Source,
                        FileRole::Bibliography => LatexFileRole::Bibliography,
                        FileRole::Picture => LatexFileRole::Picture,
                    },
                    depth: file.depth,
                    missing: file.missing,
                })
                .collect(),
            sections: graph
                .sections
                .into_iter()
                .map(|section| LatexProjectSection {
                    file: section.file,
                    line: section.line,
                    level: section.level,
                    title: section.title,
                })
                .collect(),
            labels: graph
                .labels
                .into_iter()
                .map(|label| LatexProjectLabel {
                    file: label.file,
                    line: label.line,
                    name: label.name,
                })
                .collect(),
            citations,
            cited: graph.cited,
            library,
            preamble,
            included,
        };
        Ok(LatexProject {
            folder,
            main,
            candidates,
            view,
        })
    }
}

impl DocumentRuntime {
    /// My Library's entries a project could cite but its own `.bib` files lack. A project
    /// that reads the library itself gets none, as its citations list them already.
    fn library_citations(
        &self,
        folder: &Path,
        graph: &lino_application::projects::ProjectGraph,
        citations: &[LatexCitation],
    ) -> Vec<LatexCitation> {
        let Some(library) = self.library_file() else {
            return Vec::new();
        };
        let read = graph
            .files
            .iter()
            .filter(|file| file.role == FileRole::Bibliography && !file.missing)
            .any(|file| folder.join(&file.path).canonicalize().ok().as_ref() == Some(&library));
        let Some(home) = library.parent().filter(|_| !read) else {
            return Vec::new();
        };
        let open: HashMap<PathBuf, Snapshot> = self
            .open_texts(home)
            .unwrap_or_default()
            .into_iter()
            .filter(|(path, _, _)| *path == library)
            .map(|(path, _, text)| (path, text))
            .collect();
        let known: std::collections::HashSet<String> = citations
            .iter()
            .map(|citation| citation.key.to_lowercase())
            .collect();
        let shown = library.to_string_lossy().into_owned();
        Reader {
            folder: home.to_path_buf(),
            open: &open,
            cache: &self.latex_sources,
        }
        .entries_at(&library)
        .iter()
        .filter(|entry| !known.contains(&entry.key.to_lowercase()))
        .map(|entry| citation(entry, shown.clone()))
        .collect()
    }
}

/// An entry as the page shows it, found in `file`.
fn citation(entry: &BibEntry, file: String) -> LatexCitation {
    LatexCitation {
        key: entry.key.clone(),
        title: entry.title.clone(),
        author: entry.author.clone(),
        year: entry.year.clone(),
        file,
        line: entry.line,
        cited: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_are_named_from_a_folder() {
        let folder = Path::new("/p/thesis");
        assert_eq!(
            relative(folder, Path::new("/p/thesis/ch/a.tex")).as_deref(),
            Some("ch/a.tex")
        );
        assert_eq!(relative(folder, Path::new("/p/other.tex")), None);
        assert_eq!(seen_from(folder, Path::new("/p/main.tex")), "../main.tex");
        assert_eq!(
            seen_from(folder, Path::new("/p/x/main.tex")),
            "../x/main.tex"
        );
        assert_eq!(
            seen_from(folder, Path::new("/p/thesis/main.tex")),
            "main.tex"
        );
    }
}
