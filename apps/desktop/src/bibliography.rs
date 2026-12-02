//! A bibliography's Cite: `\cite{key}` goes to the LaTeX document last shown, in any
//! window, which comes forward with the citation at its cursor. With no LaTeX document
//! open, the citation goes to the clipboard instead.
use crate::host::{Host, TabId};
use serde_json::{json, Value};

impl Host {
    pub fn cite(&mut self, from: TabId, key: &str) {
        let latex = |host: &Host, id: &TabId| {
            host.tabs
                .get(id)
                .is_some_and(|doc| doc.document.latex && doc.document.session.is_some())
        };
        // The LaTeX document last shown, else the last one in this window's strip.
        let frame = self.tabs.get(&from).map(|doc| doc.frame);
        let target = self.latex_recent.filter(|id| latex(self, id)).or_else(|| {
            let frame = self.frames.get(&frame?)?;
            frame.tabs.iter().rev().copied().find(|id| latex(self, id))
        });
        let citation = format!("\\cite{{{key}}}");
        let Some((target, session)) = target.and_then(|id| {
            let doc = self.tabs.get(&id)?;
            Some((id, doc.document.session.clone()?))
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
            doc.window.set_focus();
        }
        self.select_tab(target);
        self.focus_editor(target);
        self.call(
            target,
            "insertLatexReference",
            vec![json!(session), json!("cite"), json!(key)],
            move |host, target, result| {
                // A read-only document, or one in the middle of typing a character, waits.
                if !matches!(result, Ok(Value::Bool(true))) {
                    let notice = host.text(
                        "bibliography.citeRefused",
                        "%@ could not be written here; this document can't be edited right now.",
                        &[&citation],
                    );
                    host.notice(target, &notice);
                }
            },
        );
    }
}
