//! User-facing document profiles shared by navigation, sessions and hosts.

#[derive(Clone, Copy, Debug, Eq, PartialEq, Default)]
pub enum DocumentKind {
    #[default]
    Markdown,
    Latex,
    /// A BibTeX file, which the editor shows as a library of entries over its source.
    Bibliography,
    /// Any other plain-text file: code, configuration, data or notes. It opens as source,
    /// highlighted by its extension where the editor knows the language.
    Text,
}

impl DocumentKind {
    pub const MARKDOWN_EXTENSIONS: &'static [&'static str] =
        &["md", "markdown", "mdown", "mkd", "txt"];
    pub const LATEX_EXTENSIONS: &'static [&'static str] = &["tex"];
    pub const BIBLIOGRAPHY_EXTENSIONS: &'static [&'static str] = &["bib"];
    /// Plain-text formats people keep beside their writing. SVG is left out: the file tree
    /// shows it as an image.
    pub const TEXT_EXTENSIONS: &'static [&'static str] = &[
        // Notes and markup other than Markdown.
        "text",
        "log",
        "rst",
        "adoc",
        "asciidoc",
        "org",
        "textile",
        "wiki",
        "ris",
        "nfo",
        // Data and configuration.
        "csv",
        "tsv",
        "json",
        "jsonc",
        "json5",
        "jsonl",
        "ndjson",
        "geojson",
        "yaml",
        "yml",
        "toml",
        "ini",
        "cfg",
        "conf",
        "properties",
        "env",
        "xml",
        "plist",
        "graphql",
        "proto",
        // Code.
        "py",
        "pyi",
        "r",
        "jl",
        "m",
        "js",
        "mjs",
        "cjs",
        "jsx",
        "ts",
        "mts",
        "cts",
        "tsx",
        "vue",
        "svelte",
        "html",
        "htm",
        "css",
        "scss",
        "sass",
        "less",
        "rs",
        "go",
        "c",
        "h",
        "cc",
        "cpp",
        "cxx",
        "hh",
        "hpp",
        "hxx",
        "cs",
        "java",
        "kt",
        "kts",
        "scala",
        "swift",
        "dart",
        "rb",
        "php",
        "pl",
        "pm",
        "lua",
        "hs",
        "ml",
        "mli",
        "ex",
        "exs",
        "erl",
        "clj",
        "cljs",
        "el",
        "lisp",
        "scm",
        "elm",
        "zig",
        "nim",
        "v",
        "sv",
        "vhd",
        "vhdl",
        "sql",
        "sh",
        "bash",
        "zsh",
        "fish",
        "ps1",
        "bat",
        "cmd",
        "vim",
        "cmake",
        "gradle",
        "make",
        "mk",
        "dockerfile",
        "tf",
        "nix",
        "diff",
        "patch",
        "sty",
        "cls",
        "bst",
        "dtx",
        "ins",
        "typ",
    ];

    pub fn from_extension(extension: &str) -> Option<Self> {
        let extension = extension.to_ascii_lowercase();
        if Self::LATEX_EXTENSIONS.contains(&extension.as_str()) {
            Some(Self::Latex)
        } else if Self::BIBLIOGRAPHY_EXTENSIONS.contains(&extension.as_str()) {
            Some(Self::Bibliography)
        } else if Self::MARKDOWN_EXTENSIONS.contains(&extension.as_str()) {
            Some(Self::Markdown)
        } else if Self::TEXT_EXTENSIONS.contains(&extension.as_str()) {
            Some(Self::Text)
        } else {
            None
        }
    }

    pub fn from_label(label: &str) -> Self {
        std::path::Path::new(label)
            .extension()
            .and_then(|extension| extension.to_str())
            .and_then(Self::from_extension)
            .unwrap_or_default()
    }

    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::Markdown => "markdown",
            Self::Latex => "latex",
            Self::Bibliography => "bibliography",
            Self::Text => "text",
        }
    }

    pub fn supports_extension(extension: &str) -> bool {
        Self::from_extension(extension).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_case_insensitive_document_profiles() {
        assert_eq!(
            DocumentKind::from_extension("MD"),
            Some(DocumentKind::Markdown)
        );
        assert_eq!(
            DocumentKind::from_extension("TeX"),
            Some(DocumentKind::Latex)
        );
        assert_eq!(DocumentKind::from_label("paper.tex"), DocumentKind::Latex);
        assert_eq!(
            DocumentKind::from_label("refs.BIB"),
            DocumentKind::Bibliography
        );
        assert_eq!(DocumentKind::from_extension("RS"), Some(DocumentKind::Text));
        assert_eq!(DocumentKind::from_label("data.csv"), DocumentKind::Text);
        assert_eq!(DocumentKind::from_extension("exe"), None);
        assert_eq!(DocumentKind::from_extension("pdf"), None);
    }

    #[test]
    fn text_formats_never_shadow_another_profile_or_an_image() {
        for extension in DocumentKind::TEXT_EXTENSIONS {
            assert_eq!(extension.to_ascii_lowercase(), *extension);
            assert!(!DocumentKind::MARKDOWN_EXTENSIONS.contains(extension));
            assert!(!DocumentKind::LATEX_EXTENSIONS.contains(extension));
            assert!(!DocumentKind::BIBLIOGRAPHY_EXTENSIONS.contains(extension));
            assert!(!["pdf", "svg", "png", "jpg"].contains(extension));
        }
        let mut sorted = DocumentKind::TEXT_EXTENSIONS.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), DocumentKind::TEXT_EXTENSIONS.len());
    }
}
