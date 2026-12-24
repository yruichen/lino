//! What a LaTeX source says about its project, read from the text alone: the files it
//! brings in, its sectioning commands and labels, and whether it starts a document. One
//! pass over the text; comments, `\verb` and verbatim environments are skipped.

/// Sectioning levels, matching the editor's outline: parts and chapters at the top.
const LEVELS: [(&str, u8); 7] = [
    ("part", 1),
    ("chapter", 1),
    ("section", 2),
    ("subsection", 3),
    ("subsubsection", 4),
    ("paragraph", 5),
    ("subparagraph", 6),
];
/// ConTeXt's sectioning, `\\startsection[title={…}]` and its kin, at the same levels.
const CONTEXT_LEVELS: [(&str, u8); 9] = [
    ("startpart", 1),
    ("startchapter", 1),
    ("starttitle", 1),
    ("startsection", 2),
    ("startsubject", 2),
    ("startsubsection", 3),
    ("startsubsubject", 3),
    ("startsubsubsection", 4),
    ("startsubsubsubsection", 5),
];
/// Environments whose body TeX does not read as commands.
const VERBATIM: [&str; 7] = [
    "verbatim",
    "verbatim*",
    "Verbatim",
    "lstlisting",
    "minted",
    "comment",
    "filecontents",
];
/// How far into a file `% !TEX root` is looked for, as with `% !TEX program`.
const MAGIC_LINES: usize = 32;
/// The longest argument read; a brace left open runs no further than this.
const MAX_ARGUMENT: usize = 2048;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SourceFacts {
    /// `\documentclass` appears: the file starts a document of its own.
    pub document_class: bool,
    /// `% !TEX root = …` near the top, as written: relative to this file's folder.
    pub root_comment: Option<String>,
    /// What the file refers to and contains, in source order.
    pub events: Vec<SourceEvent>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceEvent {
    /// From 1.
    pub line: u32,
    pub kind: SourceEventKind,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SourceEventKind {
    /// Another source read in place, named as written: `\input`, `\include`, `\subfile`
    /// and `\import` name it from the main file's folder; `\subimport` from this file's.
    Include {
        name: String,
        from_this_file: bool,
    },
    /// A `.bib` database, one per name in `\bibliography{a,b}` or `\addbibresource`.
    Bibliography(String),
    /// `\includegraphics`, named as written; the extension may be left to TeX.
    Graphic(String),
    /// A folder `\graphicspath` adds to where pictures are looked for.
    GraphicsPath(String),
    Section {
        level: u8,
        title: String,
    },
    Label(String),
    /// The keys a citation command names, as written; `\nocite{*}` names none.
    Citation(Vec<String>),
}

/// Commands whose last argument is a list of citation keys: natbib's, biblatex's and
/// the standard ones.
const CITATIONS: [&str; 26] = [
    "cite",
    "Cite",
    "nocite",
    "citep",
    "citet",
    "citealp",
    "citealt",
    "citeauthor",
    "citeyear",
    "citeyearpar",
    "citenum",
    "parencite",
    "Parencite",
    "textcite",
    "Textcite",
    "autocite",
    "Autocite",
    "footcite",
    "footcitetext",
    "fullcite",
    "smartcite",
    "Smartcite",
    "supercite",
    "cites",
    "parencites",
    "textcites",
];

/// Reads a source's project facts in one pass.
pub fn scan(text: &str) -> SourceFacts {
    let mut facts = SourceFacts {
        root_comment: root_comment(text),
        ..SourceFacts::default()
    };
    // Comments are cut line by line, keeping the line breaks so positions stay true.
    let code: String = text
        .split('\n')
        .map(uncommented)
        .collect::<Vec<_>>()
        .join("\n");
    let bytes = code.as_bytes();
    let mut index = 0;
    let mut line = 1u32;
    while index < bytes.len() {
        match bytes[index] {
            b'\n' => {
                line += 1;
                index += 1;
            }
            b'\\' => {
                let start = index + 1;
                let mut end = start;
                while end < bytes.len() && bytes[end].is_ascii_alphabetic() {
                    end += 1;
                }
                if end == start {
                    // A control symbol such as `\%` or `\\`; a line break is still counted.
                    index = if bytes.get(start) == Some(&b'\n') {
                        start
                    } else {
                        (start + 1).min(bytes.len())
                    };
                    continue;
                }
                let name = &code[start..end];
                let at = line;
                let mut cursor = Cursor {
                    code: &code,
                    index: end,
                    line,
                };
                command(name, at, &mut cursor, &mut facts);
                index = cursor.index;
                line = cursor.line;
            }
            _ => index += 1,
        }
    }
    facts
}

/// The text before an unescaped `%`.
fn uncommented(line: &str) -> &str {
    let bytes = line.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => index += 2,
            b'%' => return &line[..index],
            _ => index += 1,
        }
    }
    line
}

/// `% !TEX root = path` (or `!TeX root`) among the first comment lines.
fn root_comment(text: &str) -> Option<String> {
    text.lines().take(MAGIC_LINES).find_map(|line| {
        let rest = line.trim_start().strip_prefix('%')?.trim_start();
        let rest = rest.strip_prefix('!')?.trim_start();
        let (word, rest) = rest.split_at(rest.find(char::is_whitespace)?);
        if !word.eq_ignore_ascii_case("tex") {
            return None;
        }
        let rest = rest.trim_start();
        let (key, value) = rest.split_once('=')?;
        if !key.trim().eq_ignore_ascii_case("root") {
            return None;
        }
        let value = value.trim();
        (!value.is_empty()).then(|| value.to_owned())
    })
}

struct Cursor<'a> {
    code: &'a str,
    index: usize,
    line: u32,
}

impl Cursor<'_> {
    fn peek(&self) -> Option<u8> {
        self.code.as_bytes().get(self.index).copied()
    }
    fn advance(&mut self) {
        if self.peek() == Some(b'\n') {
            self.line += 1;
        }
        self.index += 1;
    }
    fn skip_space(&mut self) {
        while self.peek().is_some_and(|byte| byte.is_ascii_whitespace()) {
            self.advance();
        }
    }
    fn star(&mut self) -> bool {
        self.skip_space();
        let starred = self.peek() == Some(b'*');
        if starred {
            self.advance();
        }
        starred
    }
    /// A balanced group opened by `open`, if one starts here: its inner text.
    fn group(&mut self, open: u8, close: u8) -> Option<String> {
        let saved = (self.index, self.line);
        self.skip_space();
        if self.peek() != Some(open) {
            (self.index, self.line) = saved;
            return None;
        }
        self.advance();
        let start = self.index;
        let mut depth = 1;
        while let Some(byte) = self.peek() {
            if self.index - start > MAX_ARGUMENT {
                break;
            }
            match byte {
                b'\\' => {
                    self.advance();
                    if self.peek().is_some() {
                        self.advance();
                    }
                    continue;
                }
                byte if byte == open && open != close => depth += 1,
                byte if byte == close => {
                    depth -= 1;
                    if depth == 0 {
                        let inner = self.code[start..self.index].to_owned();
                        self.advance();
                        return Some(inner);
                    }
                }
                _ => {}
            }
            self.advance();
        }
        (self.index, self.line) = saved;
        None
    }
    fn argument(&mut self) -> Option<String> {
        self.group(b'{', b'}')
    }
    fn options(&mut self) {
        self.group(b'[', b']');
    }
    /// TeX's own `\input name`: a name up to the next space or brace.
    fn bare_name(&mut self) -> Option<String> {
        self.skip_space();
        let start = self.index;
        while self
            .peek()
            .is_some_and(|byte| !byte.is_ascii_whitespace() && !b"{}\\%".contains(&byte))
        {
            self.advance();
        }
        (self.index > start).then(|| self.code[start..self.index].to_owned())
    }
    /// Moves past `\end{name}`, or to the end when it never comes.
    fn skip_to_end(&mut self, name: &str) {
        let marker = format!("\\end{{{name}}}");
        match self.code[self.index..].find(&marker) {
            Some(offset) => {
                let end = self.index + offset + marker.len();
                while self.index < end {
                    self.advance();
                }
            }
            None => {
                while self.peek().is_some() {
                    self.advance();
                }
            }
        }
    }
}

fn command(name: &str, line: u32, cursor: &mut Cursor, facts: &mut SourceFacts) {
    let mut push = |kind| facts.events.push(SourceEvent { line, kind });
    match name {
        // ConTeXt's documents start with `\\starttext`, or `\\startproduct` for one in parts.
        "documentclass" | "starttext" | "startproduct" => facts.document_class = true,
        "input" | "include" | "subfile" => {
            let name = cursor.argument().or_else(|| {
                if name == "input" {
                    cursor.bare_name()
                } else {
                    None
                }
            });
            if let Some(name) = name.map(|name| name.trim().to_owned()) {
                if !name.is_empty() {
                    push(SourceEventKind::Include {
                        name,
                        from_this_file: false,
                    });
                }
            }
        }
        "import" | "subimport" | "inputfrom" | "subinputfrom" | "includefrom"
        | "subincludefrom" => {
            cursor.star();
            if let (Some(folder), Some(file)) = (cursor.argument(), cursor.argument()) {
                let folder = folder.trim().trim_end_matches('/');
                let path = if folder.is_empty() {
                    file.trim().to_owned()
                } else {
                    format!("{folder}/{}", file.trim())
                };
                push(SourceEventKind::Include {
                    name: path,
                    from_this_file: name.starts_with("sub"),
                });
            }
        }
        "bibliography" | "addbibresource" | "addglobalbib" | "addsectionbib" => {
            cursor.options();
            if let Some(names) = cursor.argument() {
                for name in names
                    .split(',')
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                {
                    push(SourceEventKind::Bibliography(name.to_owned()));
                }
            }
        }
        "includegraphics" => {
            cursor.star();
            cursor.options();
            cursor.options();
            if let Some(name) = cursor.argument() {
                let name = name.trim();
                if !name.is_empty() {
                    push(SourceEventKind::Graphic(name.to_owned()));
                }
            }
        }
        "graphicspath" => {
            if let Some(paths) = cursor.argument() {
                let mut inner = Cursor {
                    code: &paths,
                    index: 0,
                    line,
                };
                while let Some(folder) = inner.argument() {
                    push(SourceEventKind::GraphicsPath(folder.trim().to_owned()));
                }
            }
        }
        name if CITATIONS.contains(&name) => {
            cursor.star();
            // `\cites` and its kin take several `[pre][post]{keys}` groups in a row.
            let mut keys = Vec::new();
            loop {
                cursor.options();
                cursor.options();
                let Some(list) = cursor.argument() else {
                    break;
                };
                keys.extend(
                    list.split(',')
                        .map(str::trim)
                        .filter(|key| !key.is_empty() && *key != "*")
                        .map(str::to_owned),
                );
                if !name.ends_with("cites") {
                    break;
                }
            }
            if !keys.is_empty() {
                push(SourceEventKind::Citation(keys));
            }
        }
        "label" => {
            if let Some(name) = cursor.argument() {
                let name = name.trim();
                if !name.is_empty() {
                    push(SourceEventKind::Label(name.to_owned()));
                }
            }
        }
        "verb" => {
            // `\verb|text|`: the next character closes it, whatever it is.
            cursor.star();
            if let Some(delimiter) = cursor.peek().filter(|byte| !byte.is_ascii_alphabetic()) {
                cursor.advance();
                while let Some(byte) = cursor.peek() {
                    cursor.advance();
                    if byte == delimiter || byte == b'\n' {
                        break;
                    }
                }
            }
        }
        "begin" => {
            if let Some(environment) = cursor.argument() {
                let environment = environment.trim();
                if VERBATIM.contains(&environment) {
                    cursor.skip_to_end(environment);
                }
            }
        }
        _ if name.starts_with("start") => {
            if let Some(&(_, level)) = CONTEXT_LEVELS.iter().find(|(command, _)| *command == name) {
                let Some(options) = cursor.group(b'[', b']') else {
                    return;
                };
                if let Some(title) = context_value(&options, "title") {
                    push(SourceEventKind::Section {
                        level,
                        title: plain(&title),
                    });
                }
                if let Some(reference) = context_value(&options, "reference") {
                    push(SourceEventKind::Label(reference));
                }
            }
        }
        _ => {
            if let Some(&(_, level)) = LEVELS.iter().find(|(command, _)| *command == name) {
                cursor.star();
                cursor.options();
                if let Some(title) = cursor.argument() {
                    push(SourceEventKind::Section {
                        level,
                        title: plain(&title),
                    });
                }
            }
        }
    }
}

/// One key's value in ConTeXt's `key=value` options: braces taken off, or up to the
/// next comma.
fn context_value(options: &str, key: &str) -> Option<String> {
    let mut depth = 0;
    let mut start = 0;
    let bytes = options.as_bytes();
    let mut entries = Vec::new();
    for (index, byte) in bytes.iter().enumerate() {
        match byte {
            b'{' => depth += 1,
            b'}' => depth -= 1,
            b',' if depth == 0 => {
                entries.push(&options[start..index]);
                start = index + 1;
            }
            _ => {}
        }
    }
    entries.push(&options[start..]);
    entries
        .into_iter()
        .find_map(|entry| {
            let (name, value) = entry.split_once('=')?;
            (name.trim() == key).then(|| {
                let value = value.trim();
                value
                    .strip_prefix('{')
                    .and_then(|inner| inner.strip_suffix('}'))
                    .unwrap_or(value)
                    .trim()
                    .to_owned()
            })
        })
        .filter(|value| !value.is_empty())
}

/// Commands that print their own name.
const LOGOS: [&str; 6] = ["TeX", "LaTeX", "LaTeXe", "BibTeX", "XeTeX", "LuaTeX"];

/// A title as the reader sees it: commands dropped, their text kept.
pub(super) fn plain(title: &str) -> String {
    let mut text = String::with_capacity(title.len());
    let mut chars = title.chars().peekable();
    while let Some(char) = chars.next() {
        match char {
            '\\' => {
                if chars
                    .peek()
                    .is_some_and(|next| next.is_ascii_alphabetic() || *next == '@')
                {
                    let mut name = String::new();
                    while let Some(next) = chars
                        .peek()
                        .copied()
                        .filter(|next| next.is_ascii_alphabetic() || *next == '@')
                    {
                        name.push(next);
                        chars.next();
                    }
                    if LOGOS.contains(&name.as_str()) {
                        text.push_str(if name == "LaTeXe" { "LaTeX2e" } else { &name });
                    }
                    if chars.peek() == Some(&'*') {
                        chars.next();
                    }
                    while chars.peek().is_some_and(|next| next.is_whitespace()) {
                        chars.next();
                    }
                    if let Some(letter) = letter(&name) {
                        // `{\L}ukasz`: `\L`, `\ss`, `\o` and `\aa` stand for letters.
                        text.push_str(letter);
                    } else if let Some(mark) = letter_accent(&name) {
                        // `\v{c}`, `\c c`, `\H{o}`: the letter with its mark, as in `Dvořák`.
                        chars.next_if_eq(&'{');
                        if let Some(letter) = accented(&mut chars) {
                            text.push(letter);
                            text.push(mark);
                        }
                    }
                } else if let Some(next) = chars.next() {
                    match accent(next) {
                        // `\"u` and `\"{u}`: the letter with its accent, as in `Gödel`.
                        Some(mark) => {
                            chars.next_if_eq(&'{');
                            if let Some(letter) = accented(&mut chars) {
                                text.push(letter);
                                text.push(mark);
                            }
                        }
                        // `\&`, `\%`, `\_` stand for the character itself.
                        None => text.push(next),
                    }
                }
            }
            '{' | '}' | '$' => {}
            '~' => text.push(' '),
            char => text.push(char),
        }
    }
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The letter an accent goes on: a plain letter, or `\i` and `\j`, the dotless forms
/// written under an accent as in `\'{\i}`, which read as `i` and `j` with it.
fn accented(chars: &mut std::iter::Peekable<std::str::Chars>) -> Option<char> {
    if let Some(letter) = chars.next_if(|letter| letter.is_alphabetic()) {
        return Some(letter);
    }
    let mut ahead = chars.clone();
    if ahead.next() != Some('\\') {
        return None;
    }
    let letter = ahead.next().filter(|letter| matches!(letter, 'i' | 'j'))?;
    if ahead.peek().is_some_and(char::is_ascii_alphabetic) {
        return None;
    }
    chars.next();
    chars.next();
    Some(letter)
}

/// Commands that stand for a letter of their own.
fn letter(name: &str) -> Option<&'static str> {
    Some(match name {
        "ss" => "ß",
        "o" => "ø",
        "O" => "Ø",
        "l" => "ł",
        "L" => "Ł",
        "aa" => "å",
        "AA" => "Å",
        "ae" => "æ",
        "AE" => "Æ",
        "oe" => "œ",
        "OE" => "Œ",
        "i" => "ı",
        "j" => "ȷ",
        "textendash" => "–",
        "textemdash" => "—",
        "dots" | "ldots" | "textellipsis" => "…",
        _ => return None,
    })
}

/// The combining mark a letter accent command puts on the next letter.
fn letter_accent(name: &str) -> Option<char> {
    Some(match name {
        "c" => '\u{327}',
        "v" => '\u{30C}',
        "H" => '\u{30B}',
        "u" => '\u{306}',
        "k" => '\u{328}',
        "r" => '\u{30A}',
        "d" => '\u{323}',
        "b" => '\u{331}',
        _ => return None,
    })
}

/// The combining mark a symbol accent command puts on the next letter.
fn accent(symbol: char) -> Option<char> {
    Some(match symbol {
        '"' => '\u{308}',
        '\'' => '\u{301}',
        '`' => '\u{300}',
        '^' => '\u{302}',
        '~' => '\u{303}',
        '=' => '\u{304}',
        '.' => '\u{307}',
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(text: &str) -> Vec<(u32, SourceEventKind)> {
        scan(text)
            .events
            .into_iter()
            .map(|event| (event.line, event.kind))
            .collect()
    }

    #[test]
    fn a_main_file_names_what_it_brings_in_in_order() {
        let facts = scan(
            "% !TEX root = ../thesis.tex\n\\documentclass{book}\n\\graphicspath{{figures/}{img/}}\n\\begin{document}\n\\chapter{Intro \\emph{now}}\\label{ch:intro}\n\\input{chapters/one}\n\\include{chapters/two.tex}\n\\input appendix\n\\includegraphics[width=3cm]{plot}\n\\bibliography{refs, extra}\n\\end{document}\n",
        );
        assert!(facts.document_class);
        assert_eq!(facts.root_comment.as_deref(), Some("../thesis.tex"));
        let include = |name: &str| SourceEventKind::Include {
            name: name.into(),
            from_this_file: false,
        };
        assert_eq!(
            facts
                .events
                .into_iter()
                .map(|event| (event.line, event.kind))
                .collect::<Vec<_>>(),
            vec![
                (3, SourceEventKind::GraphicsPath("figures/".into())),
                (3, SourceEventKind::GraphicsPath("img/".into())),
                (
                    5,
                    SourceEventKind::Section {
                        level: 1,
                        title: "Intro now".into()
                    }
                ),
                (5, SourceEventKind::Label("ch:intro".into())),
                (6, include("chapters/one")),
                (7, include("chapters/two.tex")),
                (8, include("appendix")),
                (9, SourceEventKind::Graphic("plot".into())),
                (10, SourceEventKind::Bibliography("refs".into())),
                (10, SourceEventKind::Bibliography("extra".into())),
            ]
        );
    }

    #[test]
    fn context_sections_and_references_are_read() {
        let facts = scan(
            "\\starttext\n\\startchapter[title={Results, then more},reference=ch:res]\n\\startsubsection[reference=sub:a, title=Plain]\n\\startsection[reference=only]\n",
        );
        assert!(facts.document_class);
        let events: Vec<_> = facts
            .events
            .into_iter()
            .map(|event| (event.line, event.kind))
            .collect();
        assert_eq!(
            events,
            vec![
                (
                    2,
                    SourceEventKind::Section {
                        level: 1,
                        title: "Results, then more".into()
                    }
                ),
                (2, SourceEventKind::Label("ch:res".into())),
                (
                    3,
                    SourceEventKind::Section {
                        level: 3,
                        title: "Plain".into()
                    }
                ),
                (3, SourceEventKind::Label("sub:a".into())),
                (4, SourceEventKind::Label("only".into())),
            ]
        );
    }

    #[test]
    fn comments_verbatim_and_escaped_percents_hide_nothing_else() {
        let events = kinds(
            "50\\% done % \\input{commented}\n\\section*[Short]{Long \\& wide}\n\\begin{verbatim}\n\\input{shown-not-read}\n\\end{verbatim}\n\\verb|\\label{no}| \\label{yes}\n",
        );
        assert_eq!(
            events,
            vec![
                (
                    2,
                    SourceEventKind::Section {
                        level: 2,
                        title: "Long & wide".into()
                    }
                ),
                (6, SourceEventKind::Label("yes".into())),
            ]
        );
    }

    #[test]
    fn subimports_name_their_file_from_the_including_one() {
        assert_eq!(
            kinds("\\import{parts/}{a}\n\\subimport*{sections}{b.tex}\n"),
            vec![
                (
                    1,
                    SourceEventKind::Include {
                        name: "parts/a".into(),
                        from_this_file: false
                    }
                ),
                (
                    2,
                    SourceEventKind::Include {
                        name: "sections/b.tex".into(),
                        from_this_file: true
                    }
                ),
            ]
        );
    }

    #[test]
    fn a_root_comment_needs_its_marker() {
        assert_eq!(
            scan("%!TeX root=main.tex\n").root_comment.as_deref(),
            Some("main.tex")
        );
        assert_eq!(scan("% TEX root = main.tex\n").root_comment, None);
        assert_eq!(scan("% !TEX program = xelatex\n").root_comment, None);
        assert!(!scan("\\section{x}").document_class);
    }

    #[test]
    fn an_unclosed_argument_stops_without_swallowing_the_file() {
        let events = kinds("\\section{Open\n\\label{after}\n");
        assert_eq!(events, vec![(2, SourceEventKind::Label("after".into()))]);
    }
}
