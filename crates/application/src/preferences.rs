//! Platform-independent effective editor preferences. No filesystem or wire types.

/// Interface languages the hosts offer, plus "system" to follow the operating system.
pub const LANGUAGES: [&str; 9] = [
    "system", "en", "zh-Hans", "zh-Hant", "ja", "ko", "es", "fr", "de",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Preferences {
    pub language: String,
    pub theme: String,
    pub theme_family: String,
    pub custom_themes: Vec<crate::themes::ThemeDefinition>,
    pub body_font: String,
    pub background_image: String,
    pub background_opacity: u32,
    pub surface_opacity: u32,
    pub glass_style: String,
    pub image_insertion: String,
    pub use_theme_font_size: bool,
    pub use_theme_line_height: bool,
    pub auto_save: bool,
    /// Seconds of quiet before an automatic save.
    pub auto_save_delay: u32,
    /// Open the documents that were open at the last quit when Lino starts without files.
    pub reopen_documents: bool,
    pub automatic_update_checks: bool,
    pub include_prerelease_updates: bool,
    pub font_size: u32,
    pub line_height: u32,
    pub page_width: u32,
    pub content_width: String,
    pub spell_check: bool,
    pub continue_lists: bool,
    /// Typing an opening bracket or quote in Markdown also inserts its closing partner.
    pub auto_pair: bool,
    /// Typed straight quotes, double hyphens and three dots become “”, – and … in Markdown prose.
    pub smart_punctuation: bool,
    pub code_wrap: bool,
    pub code_numbers: bool,
    /// "visual" or "source": the mode a Markdown document opens in.
    pub open_mode: String,
    /// Focus and typewriter mode a document opens with; the View menu still toggles them per document.
    pub focus_mode: bool,
    pub typewriter_mode: bool,
    /// Whether documents open with the writing check on; View ▸ Check Writing still toggles it per document.
    pub writing_check: bool,
    /// Whether the status bar shows the word count.
    pub show_word_count: bool,
    /// Tints the line holding the cursor.
    pub highlight_current_line: bool,
    /// Edit mode shows blank lines as typed, instead of one even gap between blocks.
    pub keep_blank_lines: bool,
    /// "2", "4" or "tab": what one level of indentation inserts.
    pub indent_unit: String,
    /// "tab" or "window": where a file opened from Finder, the Dock or File ▸ Open goes.
    pub open_in: String,
    /// "focus" hides the sidebar and switches with Cmd-P; "project" keeps files and outline beside the page.
    pub window_layout: String,
    /// "comfortable" or "compact": how tightly native chrome such as the sidebar is spaced.
    pub interface_density: String,
    /// "standard" or "large": the size of the window's own text; documents have `font_size`.
    pub interface_text: String,
    /// Whether menus, dialogs and panels ease in; off also when the system asks for less motion.
    pub animations: bool,
    /// Whether the status bar shows below the document.
    pub show_status_bar: bool,
    /// "welcome" or "blank": what a launch with no files to open starts with.
    pub start_with: String,
    /// The font of source, LaTeX and code; empty for the system's monospaced font.
    pub code_font: String,
    /// Line numbers beside LaTeX, BibTeX and other source documents.
    pub line_numbers: bool,
    /// "system", "light" or "dark": the app's icon in the macOS Dock while Lino runs.
    pub app_icon: String,
    /// "xelatex", "lualatex", "pdflatex", or another engine's name such as "uplatex" or
    /// "context" (see `CompileProfile::engine`): the engine LaTeX documents compile with,
    /// unless a document names its own with `% !TEX program`.
    pub latex_engine: String,
    /// Compile a LaTeX document after a pause in typing, without saving it.
    pub latex_auto_compile: bool,
    /// Milliseconds of quiet before that compile.
    pub latex_auto_compile_delay: u32,
    /// Saving a LaTeX document also compiles it.
    pub latex_compile_on_save: bool,
    /// The `.bib` file that is My Library; empty until one is created or chosen. Only the
    /// path is kept here; the file itself stays where the user keeps it.
    pub library_path: String,
    pub snippets: Vec<Snippet>,
}

/// The editors a snippet can belong to.
pub const SNIPPET_LANGUAGES: [&str; 2] = ["markdown", "latex"];
/// More than anyone keeps by hand; it keeps the completion list quick.
pub const SNIPPET_LIMIT: usize = 200;

/// A snippet the user wrote: typed as `;name` in the editor of its language.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Snippet {
    pub name: String,
    pub language: String,
    pub body: String,
    pub description: String,
}
impl Snippet {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.name.is_empty()
            || self.name.chars().count() > 32
            || !self
                .name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return Err("A snippet name uses letters, digits and hyphens, up to 32");
        }
        if !SNIPPET_LANGUAGES.contains(&self.language.as_str()) {
            return Err("Unsupported snippet language");
        }
        if self.body.trim().is_empty()
            || self.body.chars().count() > 4000
            || self
                .body
                .chars()
                .any(|c| c.is_control() && c != '\n' && c != '\t')
        {
            return Err("A snippet needs text, up to 4000 characters");
        }
        if self.description.chars().count() > 80 || self.description.chars().any(char::is_control) {
            return Err("A snippet description is one line, up to 80 characters");
        }
        Ok(())
    }
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            language: "system".into(),
            theme: "system".into(),
            theme_family: "paper".into(),
            custom_themes: Vec::new(),
            body_font: String::new(),
            background_image: String::new(),
            background_opacity: 20,
            surface_opacity: 100,
            glass_style: "solid".into(),
            image_insertion: "reference".into(),
            use_theme_font_size: true,
            use_theme_line_height: true,
            auto_save: false,
            auto_save_delay: 2,
            reopen_documents: false,
            automatic_update_checks: false,
            include_prerelease_updates: true,
            font_size: 17,
            line_height: 176,
            page_width: 820,
            content_width: "adaptive".into(),
            spell_check: false,
            continue_lists: true,
            auto_pair: false,
            smart_punctuation: false,
            code_wrap: true,
            code_numbers: false,
            open_mode: "visual".into(),
            focus_mode: false,
            typewriter_mode: false,
            writing_check: false,
            show_word_count: true,
            highlight_current_line: true,
            keep_blank_lines: false,
            indent_unit: "2".into(),
            open_in: "tab".into(),
            window_layout: "focus".into(),
            interface_density: "comfortable".into(),
            interface_text: "standard".into(),
            animations: true,
            show_status_bar: true,
            start_with: "welcome".into(),
            code_font: String::new(),
            line_numbers: true,
            app_icon: "system".into(),
            latex_engine: "xelatex".into(),
            latex_auto_compile: false,
            latex_auto_compile_delay: 1500,
            latex_compile_on_save: true,
            library_path: String::new(),
            snippets: Vec::new(),
        }
    }
}
impl Preferences {
    pub fn validate(&self) -> Result<(), &'static str> {
        if !LANGUAGES.contains(&self.language.as_str()) {
            return Err("Unsupported interface language");
        }
        if !["system", "light", "dark"].contains(&self.theme.as_str()) {
            return Err("Unsupported appearance");
        }
        for (index, theme) in self.custom_themes.iter().enumerate() {
            theme.validate()?;
            if self.custom_themes[..index].iter().any(|t| t.id == theme.id) {
                return Err("Duplicate custom theme identifier");
            }
        }
        if !crate::themes::BUILTIN_FAMILIES.contains(&self.theme_family.as_str())
            && !self.custom_themes.iter().any(|t| t.id == self.theme_family)
        {
            return Err("Selected theme is unavailable");
        }
        if self.background_opacity > 100
            || self.surface_opacity > 100
            || !["solid", "regular", "clear"].contains(&self.glass_style.as_str())
            || !["reference", "copy"].contains(&self.image_insertion.as_str())
            || self.background_image.chars().any(char::is_control)
        {
            return Err("Invalid appearance or image insertion preference");
        }
        if self.body_font.chars().any(char::is_control)
            || self.code_font.chars().any(char::is_control)
        {
            return Err("Invalid font name");
        }
        if self.library_path.chars().any(char::is_control) {
            return Err("Invalid library path");
        }
        if self.snippets.len() > SNIPPET_LIMIT {
            return Err("Too many snippets");
        }
        for (index, snippet) in self.snippets.iter().enumerate() {
            snippet.validate()?;
            if self.snippets[..index].iter().any(|other| {
                other.language == snippet.language && other.name.eq_ignore_ascii_case(&snippet.name)
            }) {
                return Err("Two snippets have the same name");
            }
        }
        if !["focus", "project"].contains(&self.window_layout.as_str()) {
            return Err("Unsupported window layout");
        }
        if !["comfortable", "compact"].contains(&self.interface_density.as_str()) {
            return Err("Unsupported interface density");
        }
        if !["standard", "large"].contains(&self.interface_text.as_str())
            || !["welcome", "blank"].contains(&self.start_with.as_str())
            || !["system", "light", "dark"].contains(&self.app_icon.as_str())
        {
            return Err("Unsupported interface text, launch or app icon choice");
        }
        if crate::compile::CompileProfile::from_engine(&self.latex_engine)
            .is_none_or(|profile| profile.engine() != self.latex_engine)
        {
            return Err("Unsupported LaTeX engine");
        }
        if !["visual", "source"].contains(&self.open_mode.as_str()) {
            return Err("Unsupported editing mode");
        }
        if !["2", "4", "tab"].contains(&self.indent_unit.as_str())
            || !["tab", "window"].contains(&self.open_in.as_str())
        {
            return Err("Unsupported indentation or file opening choice");
        }
        if !["adaptive", "fixed"].contains(&self.content_width.as_str()) {
            return Err("Unsupported content width mode");
        }
        // Product control ranges, not claims about Typora's limits.
        if !(10..=40).contains(&self.font_size)
            || !(100..=240).contains(&self.line_height)
            || !(400..=2000).contains(&self.page_width)
        {
            return Err("Editor layout preference is outside the supported range");
        }
        if !(1..=60).contains(&self.auto_save_delay)
            || !(300..=10_000).contains(&self.latex_auto_compile_delay)
        {
            return Err("Saving or compiling delay is outside the supported range");
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default)]
pub struct PreferenceState {
    pub revision: u64,
    pub values: Preferences,
}
impl PreferenceState {
    pub fn replacement(&self, expected: u64, values: Preferences) -> Result<Self, &'static str> {
        if self.revision != expected {
            return Err("Preferences changed; reload before applying");
        }
        values.validate()?;
        Ok(Self {
            revision: self
                .revision
                .checked_add(1)
                .ok_or("Preference revision exhausted")?,
            values,
        })
    }
}
