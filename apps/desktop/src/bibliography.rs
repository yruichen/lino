//! A bibliography's Cite: `\cite{key}` goes to the LaTeX document last shown, or
//! `[@key]` to the Markdown note, in any window, which comes forward with the citation
//! at its cursor. With neither open, `\cite{key}` goes to the clipboard instead.
//!
//! A key cited from the literature library, or from a `.bib` the paper does not read,
//! brings its entry along: it is added to the paper's own `.bib`, so the paper compiles
//! and can be sent on as it is.
use crate::host::{Host, TabId};
use lino_runtime::library::{adopt, Adoption};
use serde_json::{json, Value};
use std::path::PathBuf;

/// What a cited key is an entry of.
pub enum CitedFrom {
    Library,
    Bibliography(PathBuf),
}

impl Host {
    pub fn cite(&mut self, from: TabId, key: &str) {
        let source = self.document_file(from).map(CitedFrom::Bibliography);
        self.cite_from(from, key, source);
    }

    /// Cites `key`, an entry of `source`, in the document last written in.
    pub fn cite_from(&mut self, from: TabId, key: &str, source: Option<CitedFrom>) {
        // A paper or a note in a tab of its own: not a bibliography, a plain text file or
        // a PDF with its note beside it.
        let writing = |host: &Host, id: &TabId| {
            host.tabs.get(id).is_some_and(|doc| {
                let document = &doc.document;
                document.session.is_some()
                    && doc.reading.is_none()
                    && (document.latex || !(document.bibliography || document.text))
            })
        };
        // The paper or note last shown, else the last one in this window's strip.
        let frame = self.tabs.get(&from).map(|doc| doc.frame);
        let target = self
            .latex_recent
            .filter(|id| writing(self, id))
            .or_else(|| {
                let frame = self.frames.get(&frame?)?;
                frame
                    .tabs
                    .iter()
                    .rev()
                    .copied()
                    .find(|id| writing(self, id))
            });
        let citation = format!("\\cite{{{key}}}");
        let Some((target, session, latex)) = target.and_then(|id| {
            let doc = self.tabs.get(&id)?;
            Some((id, doc.document.session.clone()?, doc.document.latex))
        }) else {
            let copied = arboard::Clipboard::new()
                .and_then(|mut clipboard| clipboard.set_text(citation.clone()))
                .is_ok();
            let notice = if copied {
                self.text(
                    "bibliography.citeCopied",
                    "No LaTeX document is open, so %@ is on the clipboard.",
                    &[&citation],
                )
            } else {
                self.text(
                    "bibliography.citeNowhere",
                    "Open a LaTeX document to cite %@ in it.",
                    &[&citation],
                )
            };
            return self.notice(from, &notice);
        };
        if let Some(doc) = self.tabs.get(&target) {
            self.bring_forward(&doc.window);
        }
        self.select_tab(target);
        self.focus_editor(target);
        let key = key.to_owned();
        let (citation, method, arguments) = if latex {
            let arguments = vec![json!(session), json!("cite"), json!(key)];
            (citation, "insertLatexReference", arguments)
        } else {
            (
                format!("[@{key}]"),
                "insertCitation",
                vec![json!(session), json!(key)],
            )
        };
        self.call(target, method, arguments, move |host, target, result| {
            // A read-only document, or one in the middle of typing a character, waits.
            if !matches!(result, Ok(Value::Bool(true))) {
                let notice = host.text(
                    "bibliography.citeRefused",
                    "%@ could not be written here; this document can't be edited right now.",
                    &[&citation],
                );
                return host.notice(target, &notice);
            }
            // A note reads the folder's files and those its front matter names; only a
            // paper takes the entry into a .bib of its own.
            if let Some(source) = source.filter(|_| latex) {
                host.bring_entry(target, source, &key);
            }
        });
    }

    /// A key typed from the library's suggestions in a LaTeX document.
    pub fn cite_from_library(&mut self, paper: TabId, key: &str) {
        self.bring_entry(paper, CitedFrom::Library, key);
    }

    /// The paper now cites `key` from `source`: unless its project reads that file or
    /// defines the key already, the entry is added to the project's first `.bib`. An open
    /// `.bib` takes it as an edit in its own tab, to save or undo there.
    fn bring_entry(&mut self, paper: TabId, source: CitedFrom, key: &str) {
        // Until the project has been read, what it reads is unknown; nothing is copied.
        let Some(project) = self.tabs.get(&paper).and_then(|doc| doc.project.as_ref()) else {
            return;
        };
        if let CitedFrom::Bibliography(source) = &source {
            let source = source.canonicalize().unwrap_or_else(|_| source.clone());
            if project.bibliographies.contains(&source) {
                return;
            }
        }
        let Some(target) = project.bibliographies.first().cloned() else {
            let notice = self.text(
                "bibliography.noBib",
                "This document reads no .bib file, so %@ will be undefined when it compiles. Name one with \\bibliography{…} or \\addbibresource{…}.",
                &[key],
            );
            return self.notice(paper, &notice);
        };
        let source = match &source {
            CitedFrom::Library => Ok(self.runtime.library_entry(key).unwrap_or_default()),
            CitedFrom::Bibliography(source) => self.runtime.bibliography_text(source),
        };
        let texts =
            source.and_then(|source| Ok((source, self.runtime.bibliography_text(&target)?)));
        let added = match texts {
            Ok((source, paper_text)) => match adopt(&source, key, &paper_text) {
                Adoption::Append(added) => added,
                Adoption::Present | Adoption::Missing => return,
            },
            Err(error) => return self.report(paper, &error.message),
        };
        let name = target
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let notice = self.text("bibliography.entryAdded", "Added %@ to %@.", &[key, &name]);
        let Some(tab) = self.open_tab_of(&target) else {
            return match self.runtime.append_to_bibliography(&target, &added) {
                Ok(()) => {
                    self.notice(paper, &notice);
                    self.read_project(paper);
                }
                Err(error) => self.report(paper, &error.message),
            };
        };
        let Some(session) = self
            .tabs
            .get(&tab)
            .and_then(|doc| doc.document.session.clone())
        else {
            return;
        };
        let failed = self.text(
            "bibliography.entryRefused",
            "%@ could not be added to %@; that file can't be edited right now.",
            &[key, &name],
        );
        self.call(
            tab,
            "appendBibliography",
            vec![json!(session), json!(added)],
            move |host, _, result| {
                let shown = if matches!(result, Ok(Value::Bool(true))) {
                    host.read_project(paper);
                    notice
                } else {
                    failed
                };
                host.notice(paper, &shown);
            },
        );
    }
}
