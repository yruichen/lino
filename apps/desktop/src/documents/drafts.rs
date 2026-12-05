//! Drafts of unsaved documents kept by the runtime: offering them after a launch and
//! restoring or discarding them one by one.
use super::{ask, Choice};
use crate::host::{Host, Initial, Placement};
use serde_json::Value;

impl Host {
    pub(crate) fn drafts(&self) -> Vec<Value> {
        match self.runtime.list_recoveries() {
            Ok(entries) => serde_json::to_value(entries)
                .ok()
                .and_then(|value| value.as_array().cloned())
                .unwrap_or_default(),
            Err(error) => {
                eprintln!("recovery: {}", error.message);
                vec![]
            }
        }
    }
    /// At launch, one question covers every kept draft: restore them all, go through them
    /// one by one, or leave them for File ▸ Recover Unsaved Documents. A single draft is
    /// asked about directly. Restored copies go behind the documents opening in front.
    pub(super) fn offer_drafts(&mut self) {
        let entries = self.drafts();
        if entries.len() < 2 {
            return self.review_drafts(entries);
        }
        let names = entries
            .iter()
            .map(|entry| format!("“{}”", entry["label"].as_str().unwrap_or("Untitled")))
            .collect::<Vec<_>>()
            .join(", ");
        let (all, review, later) = (
            self.text("recovery.restoreAll", "Restore All", &[]),
            self.text("recovery.review", "Choose…", &[]),
            self.text("recovery.later", "Later", &[]),
        );
        let description = format!(
            "{}\n\n{names}\n\n{}",
            self.text("recovery.title", "Recover Unsaved Documents", &[]),
            self.text(
                "recovery.detail",
                "Recovery opens an unsaved copy without overwriting the original file.",
                &[]
            )
        );
        match ask(None, description, [&all, &review, &later]) {
            Choice::Save => {
                // An unreadable draft is kept for a later look instead of failing in a tab.
                for entry in entries.iter().filter(|entry| entry["problem"].is_null()) {
                    if let Some(key) = entry["key"].as_str() {
                        self.restore_draft(key.to_owned());
                    }
                }
            }
            Choice::Discard => self.review_drafts(entries),
            Choice::Cancel => {}
        }
    }
    fn restore_draft(&mut self, key: String) {
        let placement = if self.pending.is_empty() {
            Placement::Tab
        } else {
            Placement::Background
        };
        self.pending.push((placement, Initial::Restore(key)));
    }
    /// File ▸ Recover Unsaved Documents: each kept draft in turn, or a note that there is none.
    pub fn restore_drafts(&mut self) {
        let entries = self.drafts();
        if entries.is_empty() {
            rfd::MessageDialog::new()
                .set_title("Lino")
                .set_description(self.text("recovery.emptyTitle", "No Documents to Recover", &[]))
                .show();
            return;
        }
        self.review_drafts(entries);
    }
    /// Offers each draft: restore it in a new tab, discard it, or leave this and the rest
    /// for later.
    fn review_drafts(&mut self, entries: Vec<Value>) {
        for entry in entries {
            let Some(key) = entry["key"].as_str().map(str::to_owned) else {
                continue;
            };
            let label = entry["label"].as_str().unwrap_or("Untitled");
            let problem = entry["problem"]
                .as_str()
                .map(|problem| format!("\n\n{problem}"))
                .unwrap_or_default();
            let (restore, discard, later) = (
                self.text("recovery.restore", "Restore Copy", &[]),
                self.text("recovery.discardCopy", "Discard Copy", &[]),
                self.text("recovery.later", "Later", &[]),
            );
            match ask(
                None,
                format!(
                    "{}: “{label}”\n\n{}{problem}",
                    self.text("recovery.title", "Recover Unsaved Documents", &[]),
                    self.text(
                        "recovery.detail",
                        "Recovery opens an unsaved copy without overwriting the original file.",
                        &[]
                    )
                ),
                [&restore, &discard, &later],
            ) {
                Choice::Save => self.restore_draft(key),
                Choice::Discard => {
                    if let Err(error) = self.runtime.discard_recovery(&key) {
                        eprintln!("recovery: {}", error.message);
                    }
                }
                Choice::Cancel => break,
            }
        }
    }
}
