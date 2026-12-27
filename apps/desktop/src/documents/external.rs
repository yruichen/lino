//! Changes from other apps: watching a document's file and reporting what changed.
use crate::{
    host::{Host, TabId},
    UserEvent,
};
use serde_json::json;
use std::sync::{Arc, Mutex};

impl Host {
    /// Watches the document's file; a change triggers a check of what changed.
    pub(super) fn watch_file(&mut self, id: TabId) {
        let runtime = self.runtime.clone();
        let proxy = Mutex::new(self.proxy.clone());
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        let binding = doc
            .document
            .session
            .clone()
            .zip(doc.document.file_ref.clone());
        let current = doc
            .watch
            .as_ref()
            .map(|(session, file, _)| (session.clone(), file.clone()));
        if binding == current {
            return;
        }
        doc.watch = None;
        // The page hears of it too, or a reloaded document goes on asking to be reloaded.
        if doc.external != "unchanged" {
            doc.external = "unchanged".into();
            self.shell_update(id, json!({ "external": "unchanged" }));
        }
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        if let Some((session, file)) = binding {
            let watch = runtime.watch_document(
                &session,
                &file,
                Arc::new(move || {
                    if let Ok(proxy) = proxy.lock() {
                        let _ = proxy.send_event(UserEvent::FileChanged(id));
                    }
                }),
            );
            if let Ok(watch) = watch {
                doc.watch = Some((session, file, watch));
            }
        }
    }
    pub fn check_external(&self, id: TabId) {
        let Some((session, file)) = self
            .tabs
            .get(&id)
            .and_then(|doc| doc.watch.as_ref())
            .map(|(session, file, _)| (session.clone(), file.clone()))
        else {
            return;
        };
        let runtime = self.runtime.clone();
        let proxy = self.proxy.clone();
        std::thread::spawn(move || {
            if let Ok(state) = runtime.external_change(&session, &file) {
                let _ = proxy.send_event(UserEvent::ExternalState(id, state));
            }
        });
    }
    pub fn external_state(&mut self, id: TabId, state: String) {
        let Some(doc) = self.tabs.get_mut(&id) else {
            return;
        };
        if doc.external == state {
            return;
        }
        doc.external = state.clone();
        self.shell_update(id, json!({ "external": state }));
    }
}
