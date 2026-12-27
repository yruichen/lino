use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Debug, Deserialize, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ThemeVariant {
    pub name: String,
    pub name_en: String,
    pub colors: std::collections::BTreeMap<String, String>,
}
#[derive(Clone, Debug, Deserialize, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ThemeDefinition {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub font_families: Vec<String>,
    pub font_size: u32,
    pub line_height: u32,
    pub reading_width: u32,
    pub light: ThemeVariant,
    pub dark: ThemeVariant,
}

#[derive(Clone, Debug, Deserialize, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct EditorPreferences {
    pub language: String,
    pub theme: String,
    #[serde(default = "paper_family")]
    pub theme_family: String,
    #[serde(default)]
    pub custom_themes: Vec<ThemeDefinition>,
    #[serde(default)]
    pub body_font: String,
    /// Platform bookmark interpreted only by the native appearance adapter.
    #[serde(default)]
    pub background_image: String,
    #[serde(default = "background_opacity")]
    pub background_opacity: u32,
    #[serde(default = "surface_opacity")]
    pub surface_opacity: u32,
    #[serde(default = "solid_glass")]
    pub glass_style: String,
    #[serde(default = "reference_image")]
    pub image_insertion: String,
    // Missing flags keep the typography explicitly chosen in older settings.
    #[serde(default)]
    pub use_theme_font_size: bool,
    #[serde(default)]
    pub use_theme_line_height: bool,
    pub auto_save: bool,
    #[serde(default = "auto_save_delay")]
    pub auto_save_delay: u32,
    #[serde(default)]
    pub reopen_documents: bool,
    #[serde(default)]
    pub automatic_update_checks: bool,
    #[serde(default = "include_prereleases")]
    pub include_prerelease_updates: bool,
    pub font_size: u32,
    /// Percentage, so configuration has no floating-point rounding ambiguity.
    pub line_height: u32,
    pub page_width: u32,
    /// Older settings retain their numeric width; adaptive is the new default.
    #[serde(default = "adaptive_width")]
    pub content_width: String,
    pub spell_check: bool,
    pub continue_lists: bool,
    /// Missing in older settings, which keep typing brackets and quotes unpaired.
    #[serde(default)]
    pub auto_pair: bool,
    /// Missing in older settings, which keep typed quotes, hyphens and dots as typed.
    #[serde(default)]
    pub smart_punctuation: bool,
    pub code_wrap: bool,
    pub code_numbers: bool,
    #[serde(default = "visual_mode")]
    pub open_mode: String,
    #[serde(default)]
    pub focus_mode: bool,
    #[serde(default)]
    pub typewriter_mode: bool,
    /// Missing in older settings, which open documents with the writing check off.
    #[serde(default)]
    pub writing_check: bool,
    #[serde(default = "show_word_count")]
    pub show_word_count: bool,
    #[serde(default = "show_word_count")]
    pub highlight_current_line: bool,
    /// Missing in older settings, which get even block spacing in Edit mode.
    #[serde(default)]
    pub keep_blank_lines: bool,
    #[serde(default = "two_spaces")]
    pub indent_unit: String,
    #[serde(default = "open_in_tab")]
    pub open_in: String,
    /// Settings written before the layout choice keep the sidebar they had.
    #[serde(default = "project_layout")]
    pub window_layout: String,
    #[serde(default = "comfortable_density")]
    pub interface_density: String,
    /// Settings written before these seven keep the window, launch and source as they were.
    #[serde(default = "standard_text")]
    pub interface_text: String,
    #[serde(default = "on")]
    pub animations: bool,
    #[serde(default = "on")]
    pub show_status_bar: bool,
    #[serde(default = "welcome_page")]
    pub start_with: String,
    #[serde(default)]
    pub code_font: String,
    #[serde(default = "on")]
    pub line_numbers: bool,
    #[serde(default = "system_icon")]
    pub app_icon: String,
    /// The TeX engine LaTeX documents compile with, unless one names its own.
    #[serde(default = "xelatex")]
    pub latex_engine: String,
    /// Compile a LaTeX document after a pause in typing, without saving it.
    #[serde(default)]
    pub latex_auto_compile: bool,
    #[serde(default = "latex_auto_compile_delay")]
    pub latex_auto_compile_delay: u32,
    #[serde(default = "compile_on_save")]
    pub latex_compile_on_save: bool,
    /// The `.bib` file earlier versions kept references in; its entries become the first
    /// papers of the literature library. Nothing sets it any more.
    #[serde(default)]
    pub library_path: String,
    /// The user's own snippets, typed as `;name` and expanded with Tab.
    #[serde(default)]
    pub snippets: Vec<UserSnippet>,
}
/// A snippet the user wrote in Settings.
#[derive(Clone, Debug, Deserialize, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UserSnippet {
    /// What is typed after `;`: letters, digits and hyphens.
    pub name: String,
    /// The editor it belongs to: "markdown" or "latex".
    pub language: String,
    /// The text it inserts; `${1:text}` marks a field and `${}` where the cursor ends.
    pub body: String,
    #[serde(default)]
    pub description: String,
}
fn auto_save_delay() -> u32 {
    2
}
fn latex_auto_compile_delay() -> u32 {
    1500
}
fn compile_on_save() -> bool {
    true
}
fn visual_mode() -> String {
    "visual".into()
}
fn show_word_count() -> bool {
    true
}
fn two_spaces() -> String {
    "2".into()
}
fn open_in_tab() -> String {
    "tab".into()
}
fn xelatex() -> String {
    "xelatex".into()
}
fn comfortable_density() -> String {
    "comfortable".into()
}
fn standard_text() -> String {
    "standard".into()
}
fn on() -> bool {
    true
}
fn welcome_page() -> String {
    "welcome".into()
}
fn system_icon() -> String {
    "system".into()
}
fn project_layout() -> String {
    "project".into()
}
fn adaptive_width() -> String {
    "adaptive".into()
}
fn include_prereleases() -> bool {
    true
}
fn paper_family() -> String {
    "paper".into()
}
#[derive(Clone, Debug, Deserialize, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PreferenceSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub storage_warning: Option<String>,
    pub schema_version: u32,
    pub revision: String,
    pub values: EditorPreferences,
}

fn background_opacity() -> u32 {
    20
}
fn surface_opacity() -> u32 {
    100
}
fn solid_glass() -> String {
    "solid".into()
}
fn reference_image() -> String {
    "reference".into()
}
