//! Interface text in the chosen language, from the translations the macOS app ships.
//! Text without a translation falls back to the English given at the call site.
use serde_json::{Map, Value};
use std::sync::OnceLock;

const LOCALES: &[&str] = &["en", "zh-Hans", "zh-Hant", "ja", "ko", "es", "fr", "de"];

fn tables() -> &'static Map<String, Value> {
    static TABLES: OnceLock<Map<String, Value>> = OnceLock::new();
    TABLES.get_or_init(|| {
        crate::assets::FILES
            .iter()
            .find(|(path, _)| *path == "strings.json")
            .and_then(|(_, bytes)| serde_json::from_slice(bytes).ok())
            .unwrap_or_default()
    })
}

fn system_languages() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        objc2_foundation::NSLocale::preferredLanguages()
            .iter()
            .map(|language| language.to_string())
            .collect()
    }
    #[cfg(not(target_os = "macos"))]
    {
        ["LC_ALL", "LC_MESSAGES", "LANG"]
            .iter()
            .filter_map(|name| std::env::var(name).ok())
            .map(|value| {
                value
                    .split('.')
                    .next()
                    .unwrap_or_default()
                    .replace('_', "-")
            })
            .collect()
    }
}

/// The supported locale for a language preference; "system" follows the system's order.
pub fn resolve(language: &str) -> String {
    if LOCALES.contains(&language) {
        return language.to_owned();
    }
    for candidate in system_languages() {
        let lower = candidate.to_lowercase();
        let found = if lower.starts_with("zh") {
            if ["hant", "-tw", "-hk", "-mo"]
                .iter()
                .any(|tag| lower.contains(tag))
            {
                "zh-Hant"
            } else {
                "zh-Hans"
            }
        } else {
            match LOCALES
                .iter()
                .find(|locale| lower.starts_with(&locale.to_lowercase()))
            {
                Some(locale) => locale,
                None => continue,
            }
        };
        return found.to_owned();
    }
    "en".to_owned()
}

/// The table for one locale, sent to each page.
pub fn table(locale: &str) -> Value {
    tables()
        .get(locale)
        .cloned()
        .unwrap_or_else(|| Value::Object(Map::new()))
}

/// Text for `key`, with `%@`/`%d` placeholders filled in order.
pub fn t(locale: &str, key: &str, fallback: &str, arguments: &[&str]) -> String {
    let mut text = tables()
        .get(locale)
        .and_then(|table| table.get(key))
        .and_then(Value::as_str)
        .unwrap_or(fallback)
        .to_owned();
    for argument in arguments {
        if let Some(position) = ["%@", "%d", "%ld", "%1$@"]
            .iter()
            .filter_map(|mark| text.find(mark).map(|at| (at, mark.len())))
            .min()
        {
            text.replace_range(position.0..position.0 + position.1, argument);
        }
    }
    text.replace("%%", "%")
}
