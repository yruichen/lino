//! A LaTeX project as its main file brings it together: the sources it reads in, in
//! order, the databases and pictures they name, and the sections and labels along the
//! way. Paths are relative to the main file's folder and use `/`. Each source is read
//! once, so the walk costs one scan of every file the document uses.

use super::source::{plain, SourceEventKind, SourceFacts};
use std::{collections::HashSet, sync::Arc};

/// Bounds a pathological project, not a real one.
const MAX_FILES: usize = 4096;
const MAX_ITEMS: usize = 20_000;
/// What `\includegraphics` tries when the name has no extension.
const PICTURE_EXTENSIONS: [&str; 8] = ["pdf", "png", "jpg", "jpeg", "eps", "PDF", "PNG", "JPG"];

/// Where the walk reads from: the project folder, with open documents' unsaved text.
pub trait ProjectSources {
    /// A source's facts, or `None` when the project folder has no such file.
    fn facts(&mut self, path: &str) -> Option<Arc<SourceFacts>>;
    fn exists(&mut self, path: &str) -> bool;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileRole {
    Main,
    Source,
    Bibliography,
    Picture,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectFile {
    pub path: String,
    pub role: FileRole,
    /// How deep in the include chain: the main file 0, what it reads in 1.
    pub depth: u16,
    /// Named but not in the project folder; TeX may still find it in its installation.
    pub missing: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectSection {
    pub file: String,
    pub line: u32,
    pub level: u8,
    pub title: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectLabel {
    pub file: String,
    pub line: u32,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProjectGraph {
    /// In the order the document reads them, each once.
    pub files: Vec<ProjectFile>,
    /// In document order across files.
    pub sections: Vec<ProjectSection>,
    pub labels: Vec<ProjectLabel>,
    /// The keys the sources cite, each once (as first written), in document order.
    pub cited: Vec<String>,
}

impl ProjectGraph {
    /// Whether the document reads in this source.
    pub fn reads(&self, path: &str) -> bool {
        self.files.iter().any(|file| {
            !file.missing
                && matches!(file.role, FileRole::Main | FileRole::Source)
                && file.path == path
        })
    }
}

/// Follows a main file through everything it brings in.
pub fn walk(main: &str, sources: &mut impl ProjectSources) -> ProjectGraph {
    let mut walker = Walker {
        sources,
        graph: ProjectGraph::default(),
        seen: HashSet::new(),
        cited: HashSet::new(),
        picture_folders: vec![String::new()],
    };
    walker.source(main.to_owned(), FileRole::Main, 0);
    walker.graph
}

struct Walker<'a, S> {
    sources: &'a mut S,
    graph: ProjectGraph,
    seen: HashSet<String>,
    /// Cited keys in lower case: BibTeX matches keys without regard to case.
    cited: HashSet<String>,
    picture_folders: Vec<String>,
}

impl<S: ProjectSources> Walker<'_, S> {
    fn source(&mut self, path: String, role: FileRole, depth: u16) {
        if self.graph.files.len() >= MAX_FILES || !self.seen.insert(path.clone()) {
            return;
        }
        let facts = self.sources.facts(&path);
        self.graph.files.push(ProjectFile {
            path: path.clone(),
            role,
            depth,
            missing: facts.is_none(),
        });
        let Some(facts) = facts else {
            return;
        };
        let folder = parent(&path).to_owned();
        for event in &facts.events {
            match &event.kind {
                SourceEventKind::Include {
                    name,
                    from_this_file,
                } => {
                    let base = if *from_this_file { folder.as_str() } else { "" };
                    if let Some(found) = self.tex(base, name) {
                        self.source(found, FileRole::Source, depth.saturating_add(1));
                    }
                }
                SourceEventKind::Bibliography(name) => {
                    let name = if name.ends_with(".bib") {
                        name.clone()
                    } else {
                        format!("{name}.bib")
                    };
                    if let Some(path) = join("", &name) {
                        self.other(path, FileRole::Bibliography, depth.saturating_add(1));
                    }
                }
                SourceEventKind::Graphic(name) => {
                    if let Some(path) = self.picture(name) {
                        self.other(path, FileRole::Picture, depth.saturating_add(1));
                    }
                }
                SourceEventKind::GraphicsPath(folder) => {
                    let folder = folder.trim_end_matches('/').to_owned();
                    if !self.picture_folders.contains(&folder) {
                        self.picture_folders.push(folder);
                    }
                }
                SourceEventKind::Section { level, title } => {
                    if self.graph.sections.len() < MAX_ITEMS {
                        self.graph.sections.push(ProjectSection {
                            file: path.clone(),
                            line: event.line,
                            level: *level,
                            title: title.clone(),
                        });
                    }
                }
                SourceEventKind::Citation(keys) => {
                    for key in keys {
                        if self.graph.cited.len() < MAX_ITEMS
                            && self.cited.insert(key.to_lowercase())
                        {
                            self.graph.cited.push(key.clone());
                        }
                    }
                }
                SourceEventKind::Label(name) => {
                    if self.graph.labels.len() < MAX_ITEMS {
                        self.graph.labels.push(ProjectLabel {
                            file: path.clone(),
                            line: event.line,
                            name: name.clone(),
                        });
                    }
                }
            }
        }
    }

    /// A source as TeX finds it: the name with `.tex` first, then as written. A name in
    /// neither form is reported as TeX would look for it.
    fn tex(&mut self, base: &str, name: &str) -> Option<String> {
        let path = join(base, name)?;
        if path.ends_with(".tex") {
            return Some(path);
        }
        let with_extension = format!("{path}.tex");
        if self.sources.exists(&with_extension) || !self.sources.exists(&path) {
            return Some(with_extension);
        }
        Some(path)
    }

    /// A picture in the first folder that has it, trying the usual extensions when the
    /// name has none.
    fn picture(&mut self, name: &str) -> Option<String> {
        let named = name
            .rsplit('/')
            .next()
            .is_some_and(|last| last.contains('.'));
        for folder in self.picture_folders.clone() {
            let Some(base) = join(&folder, name) else {
                continue;
            };
            if named {
                if self.sources.exists(&base) {
                    return Some(base);
                }
            } else if let Some(found) = PICTURE_EXTENSIONS
                .iter()
                .map(|extension| format!("{base}.{extension}"))
                .find(|candidate| self.sources.exists(candidate))
            {
                return Some(found);
            }
        }
        join("", name)
    }

    fn other(&mut self, path: String, role: FileRole, depth: u16) {
        if self.graph.files.len() >= MAX_FILES || !self.seen.insert(path.clone()) {
            return;
        }
        let missing = !self.sources.exists(&path);
        self.graph.files.push(ProjectFile {
            path,
            role,
            depth,
            missing,
        });
    }
}

/// `base/name` with `.` and `..` resolved; `None` when it leaves the project folder or
/// names an absolute place.
pub fn join(base: &str, name: &str) -> Option<String> {
    if name.starts_with(['/', '\\']) || name.contains(':') {
        return None;
    }
    let mut parts: Vec<&str> = base.split('/').filter(|part| !part.is_empty()).collect();
    for part in name.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn parent(path: &str) -> &str {
    path.rfind('/').map_or("", |index| &path[..index])
}

/// An entry of a `.bib` database, as a citation's hover card shows it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BibEntry {
    pub key: String,
    pub title: Option<String>,
    /// Who wrote it, short: `Lamport`, `Knuth & Lamport`, `Lamport et al.`; the editors
    /// when there are no authors.
    pub author: Option<String>,
    pub year: Option<String>,
    /// Everyone who wrote it, as a reference list names them: `Lamport, Leslie`, or
    /// `Knuth, Donald E., and Kurt Gödel`; the editors when there are no authors.
    pub names: Option<String>,
    /// Where it appeared: the journal, the book or proceedings, else the publisher.
    pub source: Option<String>,
    /// Where the entry starts, from 1.
    pub line: u32,
}

/// The entries of a `.bib` file, with their fields as the reader sees them. One pass
/// over the text: lines are counted as the blocks go by.
pub fn bib_entries(text: &str) -> Vec<BibEntry> {
    let (mut line, mut counted) = (1u32, 0usize);
    bib_blocks(text)
        .filter_map(|block| {
            let (key, fields) = block.entry(text)?;
            line += text[counted..block.span.start].matches('\n').count() as u32;
            counted = block.span.start;
            let date = field(fields, "year").or_else(|| field(fields, "date"));
            let people = field(fields, "author").or_else(|| field(fields, "editor"));
            Some(BibEntry {
                key: key.to_owned(),
                title: field(fields, "title").map(|title| plain(&title)),
                author: people.as_deref().and_then(short_names),
                names: people.as_deref().and_then(full_names),
                source: [
                    "journal",
                    "journaltitle",
                    "booktitle",
                    "publisher",
                    "school",
                    "institution",
                ]
                .iter()
                .find_map(|name| field(fields, name))
                .map(|source| plain(&source))
                .filter(|source| !source.is_empty()),
                year: date.and_then(|date| {
                    let digits: String = plain(&date)
                        .chars()
                        .take_while(char::is_ascii_digit)
                        .collect();
                    (digits.len() == 4).then_some(digits)
                }),
                line,
            })
        })
        .take(MAX_ITEMS)
        .collect()
}

/// The names in a BibTeX name list: each plain, and as written.
pub(crate) fn people(names: &str) -> Vec<(String, &str)> {
    split_top(names, " and ")
        .into_iter()
        .map(|name| (plain(name.trim()), name.trim()))
        .filter(|(name, _)| !name.is_empty())
        .collect()
}

/// `Lamport`, `Knuth & Lamport` or `Lamport et al.` from a BibTeX name list.
fn short_names(names: &str) -> Option<String> {
    let names = split_top(names, " and ");
    let surnames: Vec<String> = names
        .iter()
        .filter(|name| !name.trim().eq_ignore_ascii_case("others"))
        .filter_map(|name| surname(name))
        .collect();
    let more = names.len() > surnames.len().min(2);
    match (surnames.as_slice(), more) {
        ([], _) => None,
        ([only], false) => Some(only.clone()),
        ([first, second], false) => Some(format!("{first} & {second}")),
        ([first, ..], _) => Some(format!("{first} et al.")),
    }
}

/// Ten names at most are listed before `et al.`, as many style guides ask.
const MAX_NAMES: usize = 10;

/// A BibTeX name list as a reference list writes it: the first name family first, the
/// others as written, `and` before the last: `Knuth, Donald E., and Kurt Gödel`.
fn full_names(names: &str) -> Option<String> {
    let all = split_top(names, " and ");
    let mut people: Vec<String> = Vec::new();
    let mut more = false;
    for name in &all {
        let name = name.trim();
        if name.eq_ignore_ascii_case("others") || people.len() == MAX_NAMES {
            more = true;
            continue;
        }
        let parts = split_top(name, ",");
        let words = split_top(name, " ");
        let formatted = if people.is_empty() {
            // Family name first.
            match (parts.as_slice(), words.as_slice()) {
                ([family, rest @ ..], _) if name.contains(',') && !rest.is_empty() => {
                    format!("{}, {}", plain(family.trim()), plain(rest.join(",").trim()))
                }
                (_, [given @ .., family]) if !given.is_empty() => {
                    format!(
                        "{}, {}",
                        plain(family.trim()),
                        plain(given.join(" ").trim())
                    )
                }
                _ => plain(name),
            }
        } else {
            match parts.as_slice() {
                [family, rest @ ..] if name.contains(',') && !rest.is_empty() => {
                    format!("{} {}", plain(rest.join(",").trim()), plain(family.trim()))
                }
                _ => plain(name),
            }
        };
        let formatted = formatted.trim().to_owned();
        if !formatted.is_empty() {
            people.push(formatted);
        }
    }
    let list = match people.as_slice() {
        [] => return None,
        [only] => only.clone(),
        [first, second] if !more && first.contains(',') => format!("{first}, and {second}"),
        [first, second] if !more => format!("{first} and {second}"),
        [init @ .., last] if !more => format!("{}, and {last}", init.join(", ")),
        _ => people.join(", "),
    };
    Some(if more {
        format!("{list}, et al.")
    } else {
        list
    })
}

/// A name's family part: before the comma in `Last, First`, else its last word; a name
/// in braces, such as an organisation, is kept whole.
pub(crate) fn surname(name: &str) -> Option<String> {
    let name = name.trim();
    let family = if let Some(first) = split_top(name, ",").first().filter(|_| name.contains(',')) {
        first.trim().to_owned()
    } else {
        split_top(name, " ").last()?.trim().to_owned()
    };
    let family = plain(&family);
    (!family.is_empty()).then_some(family)
}

/// Splits on `separator` outside braces, matching letters without regard to case.
fn split_top<'a>(text: &'a str, separator: &str) -> Vec<&'a str> {
    let lower = text.to_ascii_lowercase();
    let (mut parts, mut depth, mut start, mut index) = (Vec::new(), 0usize, 0, 0);
    let bytes = text.as_bytes();
    while index < bytes.len() {
        match bytes[index] {
            b'{' => depth += 1,
            b'}' => depth = depth.saturating_sub(1),
            // Bytes, not text: `index` may fall inside a multi-byte character.
            _ if depth == 0 && lower.as_bytes()[index..].starts_with(separator.as_bytes()) => {
                parts.push(&text[start..index]);
                index += separator.len();
                start = index;
                continue;
            }
            _ => {}
        }
        index += 1;
    }
    parts.push(&text[start..]);
    parts.retain(|part| !part.trim().is_empty());
    parts
}

/// One `@kind{…}` block of a `.bib` file.
pub(crate) struct BibBlock {
    /// In lower case: `article`, `string`, `comment`…
    pub kind: String,
    /// From the `@` to just past the closing brace (the end of the text when it has none).
    pub span: std::ops::Range<usize>,
    /// Between the braces.
    pub body: std::ops::Range<usize>,
}
impl BibBlock {
    /// An entry's key and fields; none for `@string`, `@comment`, `@preamble` or an
    /// entry without a key.
    pub fn entry<'a>(&self, text: &'a str) -> Option<(&'a str, &'a str)> {
        if self.kind.is_empty() || ["string", "comment", "preamble"].contains(&self.kind.as_str()) {
            return None;
        }
        let (key, fields) = text[self.body.clone()].split_once(',')?;
        let key = key.trim();
        (!key.is_empty() && !key.contains(char::is_whitespace)).then_some((key, fields))
    }
}

/// The `@` blocks of a `.bib` file, in order.
pub(crate) fn bib_blocks(text: &str) -> impl Iterator<Item = BibBlock> + '_ {
    let bytes = text.as_bytes();
    let mut index = 0;
    std::iter::from_fn(move || {
        while let Some(offset) = text[index..].find('@') {
            let at = index + offset;
            let start = at + 1;
            let kind_end = start
                + text[start..]
                    .find(|char: char| !char.is_ascii_alphabetic())
                    .unwrap_or(text.len() - start);
            let kind = text[start..kind_end].to_ascii_lowercase();
            let mut cursor = kind_end;
            while bytes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
                cursor += 1;
            }
            let close = match bytes.get(cursor) {
                Some(b'{') => b'}',
                Some(b'(') => b')',
                _ => {
                    index = kind_end.max(start);
                    continue;
                }
            };
            let body_start = cursor + 1;
            let body_end = balanced(bytes, body_start, close).unwrap_or(text.len());
            index = body_end.max(body_start);
            return Some(BibBlock {
                kind,
                span: at..(body_end + 1).min(text.len()),
                body: body_start..body_end,
            });
        }
        None
    })
}

/// Where the group opened just before `from` closes, over nested braces.
pub(crate) fn balanced(bytes: &[u8], from: usize, close: u8) -> Option<usize> {
    let mut depth = 0usize;
    for (offset, byte) in bytes[from..].iter().enumerate() {
        match *byte {
            b'{' => depth += 1,
            b'}' if depth > 0 => depth -= 1,
            byte if byte == close && depth == 0 => return Some(from + offset),
            _ => {}
        }
    }
    None
}

/// A field's value, braced or quoted, from an entry's fields.
pub(crate) fn field(fields: &str, name: &str) -> Option<String> {
    let lower = fields.to_ascii_lowercase();
    let bytes = fields.as_bytes();
    let mut search = 0;
    while let Some(offset) = lower[search..].find(name) {
        let at = search + offset;
        search = at + name.len();
        let before = lower[..at].trim_end().chars().next_back();
        if !matches!(before, None | Some(',')) {
            continue;
        }
        let rest = lower[search..].trim_start();
        if !rest.starts_with('=') {
            continue;
        }
        let mut cursor = fields.len() - rest.len() + 1;
        while bytes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
            cursor += 1;
        }
        return match bytes.get(cursor) {
            Some(b'{') => {
                let end = balanced(bytes, cursor + 1, b'}')?;
                Some(fields[cursor + 1..end].to_owned())
            }
            Some(b'"') => {
                let end = cursor + 1 + fields[cursor + 1..].find('"')?;
                Some(fields[cursor + 1..end].to_owned())
            }
            // A bare number, as in `year = 1986`; a bare `@string` name is not text.
            Some(byte) if byte.is_ascii_digit() => {
                let digits = &fields[cursor..];
                let end = digits
                    .find(|char: char| !char.is_ascii_digit())
                    .unwrap_or(digits.len());
                Some(digits[..end].to_owned())
            }
            _ => None,
        };
    }
    None
}

#[cfg(test)]
mod tests {
    use super::super::source::scan;
    use super::*;
    use std::collections::HashMap;

    struct Folder(HashMap<&'static str, &'static str>);
    impl ProjectSources for Folder {
        fn facts(&mut self, path: &str) -> Option<Arc<SourceFacts>> {
            self.0.get(path).map(|text| Arc::new(scan(text)))
        }
        fn exists(&mut self, path: &str) -> bool {
            self.0.contains_key(path)
        }
    }

    #[test]
    fn the_main_file_brings_in_its_sources_in_document_order() {
        let mut folder = Folder(HashMap::from([
            (
                "thesis.tex",
                "\\documentclass{book}\n\\graphicspath{{figures/}}\n\\begin{document}\n\\input{chapters/intro}\n\\section{Middle}\n\\include{chapters/results}\n\\input{glyphtounicode}\n\\bibliography{refs}\n\\end{document}\n",
            ),
            (
                "chapters/intro.tex",
                "\\chapter{Intro}\\label{ch:intro}\n\\includegraphics{plot}\n\\subimport{parts/}{detail}\n",
            ),
            ("chapters/parts/detail.tex", "\\section{Detail}\n\\input{chapters/intro}\n"),
            ("chapters/results.tex", "\\chapter{Results}\n\\label{ch:results}\n"),
            ("figures/plot.pdf", ""),
            ("refs.bib", ""),
        ]));
        let graph = walk("thesis.tex", &mut folder);
        let files: Vec<_> = graph
            .files
            .iter()
            .map(|file| (file.path.as_str(), file.role, file.depth, file.missing))
            .collect();
        assert_eq!(
            files,
            vec![
                ("thesis.tex", FileRole::Main, 0, false),
                ("chapters/intro.tex", FileRole::Source, 1, false),
                ("figures/plot.pdf", FileRole::Picture, 2, false),
                ("chapters/parts/detail.tex", FileRole::Source, 2, false),
                ("chapters/results.tex", FileRole::Source, 1, false),
                ("glyphtounicode.tex", FileRole::Source, 1, true),
                ("refs.bib", FileRole::Bibliography, 1, false),
            ]
        );
        let sections: Vec<_> = graph
            .sections
            .iter()
            .map(|section| (section.title.as_str(), section.file.as_str(), section.line))
            .collect();
        assert_eq!(
            sections,
            vec![
                ("Intro", "chapters/intro.tex", 1),
                ("Detail", "chapters/parts/detail.tex", 1),
                ("Middle", "thesis.tex", 5),
                ("Results", "chapters/results.tex", 1),
            ]
        );
        assert_eq!(
            graph
                .labels
                .iter()
                .map(|label| label.name.as_str())
                .collect::<Vec<_>>(),
            ["ch:intro", "ch:results"]
        );
        assert!(graph.reads("chapters/parts/detail.tex"));
        assert!(!graph.reads("refs.bib"));
        assert!(!graph.reads("glyphtounicode.tex"));
    }

    #[test]
    fn names_cannot_leave_the_project_folder() {
        assert_eq!(join("a/b", "../c.tex").as_deref(), Some("a/c.tex"));
        assert_eq!(join("", "./x/./y").as_deref(), Some("x/y"));
        assert_eq!(join("", "../outside.tex"), None);
        assert_eq!(join("", "/etc/passwd"), None);
        assert_eq!(join("", "C:\\x.tex"), None);
    }

    #[test]
    fn bib_entries_keep_keys_and_titles_and_skip_strings() {
        let entries = bib_entries(
            "@string{ acm = \"ACM\" }\n@Book{knuth1984,\n  author = {Knuth},\n  title = {The {\\TeX}book},\n}\n@article(lamport, booktitle = {Not it}, Title = \"A \\LaTeX\\ guide\")\n@comment{ignored, title={x}}\n",
        );
        assert_eq!(
            entries,
            vec![
                BibEntry {
                    key: "knuth1984".into(),
                    title: Some("The TeXbook".into()),
                    author: Some("Knuth".into()),
                    year: None,
                    names: Some("Knuth".into()),
                    source: None,
                    line: 2,
                },
                BibEntry {
                    key: "lamport".into(),
                    title: Some("A LaTeX guide".into()),
                    author: None,
                    year: None,
                    names: None,
                    source: Some("Not it".into()),
                    line: 6,
                },
            ]
        );
    }

    #[test]
    fn bib_entries_name_authors_short_and_find_the_year() {
        let entries = bib_entries(concat!(
            "@article{one, author = {Lamport, Leslie}, year = 1986}\n",
            "@article{two, author = {Donald E. Knuth and G{\\\"o}del, Kurt}, date = {2020-05-01}}\n",
            "@article{three, author = {A. One and B. Two and C. Three}, year = {in press}}\n",
            "@article{four, author = {{World Health Organization} and others}}\n",
            "@book{five, editor = {Émile Zola}}\n",
        ));
        let shown: Vec<_> = entries
            .iter()
            .map(|entry| (entry.author.as_deref(), entry.year.as_deref(), entry.line))
            .collect();
        assert_eq!(
            shown,
            vec![
                (Some("Lamport"), Some("1986"), 1),
                (Some("Knuth & Go\u{308}del"), Some("2020"), 2),
                (Some("One et al."), None, 3),
                (Some("World Health Organization et al."), None, 4),
                (Some("Zola"), None, 5),
            ]
        );
        let names: Vec<_> = entries.iter().map(|entry| entry.names.as_deref()).collect();
        assert_eq!(
            names,
            vec![
                Some("Lamport, Leslie"),
                Some("Knuth, Donald E., and Kurt Go\u{308}del"),
                Some("One, A., B. Two, and C. Three"),
                Some("World Health Organization, et al."),
                Some("Zola, Émile"),
            ]
        );
    }

    #[test]
    fn bib_names_keep_letters_written_as_commands() {
        let entries = bib_entries(concat!(
            "@article{one, author = {Kaiser, {\\L}ukasz and Dvo\\v{r}\\'{a}k, Anton\\'{\\i}n and Gau\\ss, Carl}}\n",
            "@article{two, author = {Erd\\H{o}s, Paul and S\\o{}rensen, Kim and Fran\\c{c}ois, Jean}}\n",
        ));
        let names: Vec<_> = entries.iter().map(|entry| entry.names.as_deref()).collect();
        assert_eq!(
            names,
            vec![
                Some("Kaiser, Łukasz, Antoni\u{301}n Dvor\u{30C}a\u{301}k, and Carl Gauß"),
                Some("Erdo\u{30B}s, Paul, Kim Sørensen, and Jean Franc\u{327}ois"),
            ]
        );
    }

    #[test]
    fn bib_entries_find_where_the_work_appeared() {
        let entries = bib_entries(concat!(
            "@article{a, journal = {J. {ACM}}, publisher = {ACM}}\n",
            "@inproceedings{b, booktitle = {Proc. of X}}\n",
            "@book{c, publisher = {MIT Press}}\n",
            "@misc{d, title = {Nothing}}\n",
        ));
        let sources: Vec<_> = entries
            .iter()
            .map(|entry| entry.source.as_deref())
            .collect();
        assert_eq!(
            sources,
            vec![Some("J. ACM"), Some("Proc. of X"), Some("MIT Press"), None]
        );
    }

    #[test]
    fn the_walk_lists_cited_keys_once_in_document_order() {
        let mut sources = Folder(HashMap::from([
            (
                "main.tex",
                "\\cite{b, a}\\input{part}\\citep[p.~3]{A}\\nocite{*}\n% \\cite{hidden}\n",
            ),
            ("part.tex", "\\textcites[see][]{c}{d}\\parencite*{b}"),
        ]));
        assert_eq!(walk("main.tex", &mut sources).cited, ["b", "a", "c", "d"]);
    }
}
