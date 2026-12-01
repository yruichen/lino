//! The confirmed theme's light and dark palettes, from the same catalog the macOS host bundles.
use lino_protocol::EditorPreferences;
use serde_json::{Map, Value};

pub const CATALOG: &str = include_str!("../../../assets/themes/classic.json");

pub struct Palettes {
    pub light: Map<String, Value>,
    pub dark: Map<String, Value>,
}

pub fn palettes(values: &EditorPreferences) -> Palettes {
    let builtins: Vec<Value> = serde_json::from_str(CATALOG).unwrap_or_default();
    let custom = values
        .custom_themes
        .iter()
        .filter_map(|theme| serde_json::to_value(theme).ok());
    let themes: Vec<Value> = builtins.into_iter().chain(custom).collect();
    let chosen = themes
        .iter()
        .find(|theme| theme["id"] == values.theme_family.as_str())
        .or_else(|| themes.first());
    let colors = |variant: &str| {
        chosen
            .and_then(|theme| theme[variant]["colors"].as_object())
            .cloned()
            .unwrap_or_default()
    };
    Palettes {
        light: colors("light"),
        dark: colors("dark"),
    }
}

/// `#RRGGBB` as an opaque RGBA tuple for native window and webview backgrounds.
pub fn rgba(colors: &Map<String, Value>, role: &str) -> (u8, u8, u8, u8) {
    let hex = colors
        .get(role)
        .and_then(Value::as_str)
        .and_then(|value| u32::from_str_radix(value.trim_start_matches('#'), 16).ok())
        .unwrap_or(0xFFFFFF);
    ((hex >> 16) as u8, (hex >> 8) as u8, hex as u8, 255)
}

/// Built-in and custom themes as Settings shows them: an id, a name, both palettes, and
/// the whole definition, which "Customize" copies into a new custom theme.
pub fn choices(values: &EditorPreferences) -> Value {
    let builtins: Vec<Value> = serde_json::from_str(CATALOG).unwrap_or_default();
    let custom = values
        .custom_themes
        .iter()
        .filter_map(|theme| serde_json::to_value(theme).ok());
    Value::Array(
        builtins
            .into_iter()
            .chain(custom)
            .map(|theme| {
                serde_json::json!({
                    "id": theme["id"],
                    "name": theme["light"]["name_en"].as_str().or(theme["name"].as_str()).unwrap_or_default(),
                    "light": theme["light"]["colors"],
                    "dark": theme["dark"]["colors"],
                    "definition": theme,
                })
            })
            .collect(),
    )
}
