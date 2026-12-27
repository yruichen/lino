//! Preferences and presentation: applying the chosen values to every window and page,
//! saving changes, and keeping the sidebar's layout across launches.
use super::{locale, Host, TabId};
use crate::theme;
use lino_protocol::EditorPreferences;
use serde_json::{json, Value};
use tao::window::Theme;

impl Host {
    /// Native window colours, the menu check and everything the page draws from preferences.
    pub fn apply_preferences(&self, id: TabId) {
        self.apply_preferences_as(id, true);
    }
    /// After the system's appearance changed: everything but the window's own theme. On
    /// Linux, setting that theme makes GTK report a theme change, so setting it again
    /// here would never stop, and the window would never draw.
    pub fn follow_system_theme(&self, id: TabId) {
        self.apply_preferences_as(id, false);
    }
    fn apply_preferences_as(&self, id: TabId, set_theme: bool) {
        let Some(doc) = self.tabs.get(&id) else {
            return;
        };
        let values = &self.preferences.values;
        if set_theme {
            doc.window.set_theme(match values.theme.as_str() {
                "dark" => Some(Theme::Dark),
                "light" => Some(Theme::Light),
                _ => None,
            });
        }
        let palettes = theme::palettes(values);
        let colors = if self.dark_for(&doc.window) {
            &palettes.dark
        } else {
            &palettes.light
        };
        doc.window
            .set_background_color(Some(theme::rgba(colors, "bg")));
        #[cfg(target_os = "macos")]
        {
            use tao::platform::macos::WindowExtMacOS;
            doc.window
                .set_traffic_light_inset(super::traffic_lights(values));
            crate::app_icon::show(&values.app_icon);
        }
        self.menus
            .compact
            .set_checked(values.interface_density == "compact");
        self.shell_update(
            id,
            json!({
                "palette": { "light": palettes.light, "dark": palettes.dark },
                "themes": theme::choices(values),
                "preferences": self.preferences,
                "strings": crate::i18n::table(&locale(values)),
                "updates": self.updates.status,
            }),
        );
    }
    pub fn set_preferences(&mut self, origin: TabId, values: EditorPreferences) {
        let language_changed = values.language != self.preferences.values.language;
        match self
            .runtime
            .update_preferences(&self.preferences.revision, values)
        {
            Ok(snapshot) => {
                self.preferences = snapshot;
                let json = serde_json::to_string(&self.preferences).unwrap_or_default();
                let locale = locale(&self.preferences.values);
                if language_changed {
                    self.rebuild_menus();
                }
                // Menu checkmarks follow a change made in Settings.
                let values = &self.preferences.values;
                self.menus
                    .compact
                    .set_checked(values.interface_density == "compact");
                self.menus.word_count.set_checked(values.show_word_count);
                for id in self.tabs.keys().copied().collect::<Vec<_>>() {
                    self.apply_preferences(id);
                    if self.tabs[&id].editor_ready {
                        self.call(id, "applyPreferences", vec![json!(json)], |host, id, r| {
                            if let Err(error) = r {
                                host.report(id, &error);
                            }
                        });
                        if language_changed {
                            self.call(id, "setLocale", vec![json!(locale)], |_, _, _| {});
                        }
                    }
                }
                self.update_preferences_changed();
            }
            Err(error) => {
                self.report(origin, &error.message);
                // Redraw from the confirmed values so the control shows what was kept.
                self.apply_preferences(origin);
            }
        }
    }
    pub fn save_presentation(&mut self, value: Value) {
        self.presentation = value;
        let _ = std::fs::write(
            self.data.join("window.json"),
            serde_json::to_vec_pretty(&self.presentation).unwrap_or_default(),
        );
    }
}
