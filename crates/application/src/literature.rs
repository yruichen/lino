//! The user's literature library (decision 0029): one collection of papers for the whole
//! app, each with its details, tags, collections and, usually, its own copy of the PDF.
//! `.bib` is what papers are written with, not where they are kept: entries are read from
//! one on import, and written to one on export or when a document cites a paper.
use crate::{
    lookup::{self, escaped, identify, protected, Identifier, KEPT, MONTHS},
    papers::normal_doi,
    projects::{balanced, bib_blocks, bib_entries, people, BibEntry},
};
use std::collections::{BTreeMap, HashMap, HashSet};

/// A paper's details as a bibliography states them: its kind (`article`), its citation key
/// and its fields by lower-case name, values as LaTeX reads them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Record {
    pub kind: String,
    pub key: String,
    pub fields: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Paper {
    pub id: u32,
    pub record: Record,
    pub tags: Vec<String>,
    /// The collections it is in, by identity; a paper can be in several or none.
    pub collections: Vec<u32>,
    /// When it was added, in seconds since 1970.
    pub added: u64,
    /// Its PDF, relative to the library's folder and with `/` between names.
    pub file: Option<String>,
    /// Whether its PDF has been read for its identifier. True without a PDF.
    pub identified: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Collection {
    pub id: u32,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Library {
    /// The identity the next paper or collection gets; none is used twice.
    pub next: u32,
    pub papers: Vec<Paper>,
    pub collections: Vec<Collection>,
}

/// The details a user edits, as plain text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Detail {
    Title,
    /// One name after another, separated by `;`.
    Authors,
    Year,
    /// The journal, proceedings or publisher.
    Source,
    /// A DOI or an arXiv identifier, or a link to either.
    Identifier,
    Key,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// No such paper: it was removed meanwhile.
    Gone,
    KeyTaken,
    /// A key LaTeX could not cite.
    KeyUnusable,
    NotAnIdentifier,
}

impl Record {
    /// The details of a PDF nothing is known about yet but its name.
    pub fn untitled(name: &str) -> Self {
        let title = name.replace('_', " ");
        let title = title.trim();
        let mut record = Self {
            kind: "misc".into(),
            key: lookup::key(None, Some(title), None),
            ..Self::default()
        };
        record.set("title", &written(title));
        record
    }

    /// Puts `value` in a field, or takes the field out when there is none.
    fn set(&mut self, name: &str, value: &str) {
        if value.trim().is_empty() {
            self.fields.remove(name);
        } else {
            self.fields.insert(name.into(), value.trim().to_owned());
        }
    }

    /// The entry as a `.bib` holds it, with the usual fields first in their usual order.
    pub fn bibtex(&self) -> String {
        let usual = KEPT.iter().copied();
        let others = self
            .fields
            .keys()
            .map(String::as_str)
            .filter(|name| !KEPT.contains(name));
        let lines: Vec<String> = usual
            .chain(others)
            .filter_map(|name| {
                let value = self.fields.get(name)?;
                Some(if name == "month" && MONTHS.contains(&value.as_str()) {
                    format!("  month = {value}")
                } else {
                    format!("  {name} = {{{value}}}")
                })
            })
            .collect();
        format!("@{}{{{},\n{}\n}}", self.kind, self.key, lines.join(",\n"))
    }

    /// The details as a reader sees them.
    pub fn shown(&self) -> BibEntry {
        bib_entries(&self.bibtex())
            .into_iter()
            .next()
            .unwrap_or_else(|| BibEntry {
                key: self.key.clone(),
                title: None,
                author: None,
                year: None,
                names: None,
                source: None,
                line: 1,
            })
    }

    /// Everyone who wrote it, as they are edited: `Lamport, Leslie; Knuth, Donald E.`
    pub fn authors(&self) -> String {
        let names: Vec<String> = self.people().into_iter().map(|(name, _)| name).collect();
        names.join("; ")
    }

    fn people(&self) -> Vec<(String, &str)> {
        self.fields
            .get("author")
            .or_else(|| self.fields.get("editor"))
            .map(|names| people(names))
            .unwrap_or_default()
    }

    /// The paper it is: its DOI, else its arXiv identifier.
    pub fn identifier(&self) -> Option<Identifier> {
        self.fields
            .get("doi")
            .and_then(|doi| identify(doi))
            .or_else(|| self.arxiv())
    }

    fn arxiv(&self) -> Option<Identifier> {
        let eprint = self.fields.get("eprint").and_then(|eprint| {
            identify(&format!(
                "arXiv:{}",
                eprint.trim().trim_start_matches("arXiv:")
            ))
        });
        eprint
            .or_else(|| self.fields.get("url").and_then(|url| identify(url)))
            .filter(|found| matches!(found, Identifier::Arxiv(_)))
    }

    /// Every name it is known by, comparable: its DOI and its preprint's.
    fn identities(&self) -> Vec<String> {
        let doi = self.fields.get("doi").map(|doi| normal_doi(doi));
        let arxiv = self.arxiv().map(|id| normal_doi(&id.doi()));
        doi.into_iter()
            .chain(arxiv)
            .filter(|name| !name.is_empty())
            .collect()
    }

    fn edit(&mut self, detail: Detail, value: &str) -> Result<(), Refusal> {
        let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
        let shown = self.shown();
        // Leaving a detail as it was shown keeps how LaTeX writes it.
        let same = |current: Option<&str>| current.unwrap_or_default() == value;
        match detail {
            Detail::Title if !same(shown.title.as_deref()) => {
                self.set("title", &protected(&written(&value)));
            }
            Detail::Authors if !same(Some(&self.authors())) => {
                // A name that stays keeps its spelling: `G\"odel`, `{World Health …}`.
                let before = self.people();
                let names: Vec<String> = value
                    .split(';')
                    .map(str::trim)
                    .map(|name| {
                        before
                            .iter()
                            .find(|(plain, _)| plain == name)
                            .map_or_else(|| written(name), |(_, spelled)| (*spelled).to_owned())
                    })
                    .filter(|name| !name.is_empty())
                    .collect();
                self.fields.remove("editor");
                self.set("author", &names.join(" and "));
            }
            Detail::Year if !same(shown.year.as_deref()) => {
                self.fields.remove("date");
                self.set("year", &written(&value));
            }
            Detail::Source if !same(shown.source.as_deref()) => {
                let name = [
                    "journal",
                    "journaltitle",
                    "booktitle",
                    "publisher",
                    "school",
                    "institution",
                ]
                .into_iter()
                .find(|name| self.fields.contains_key(*name));
                let name = name.unwrap_or(match self.kind.as_str() {
                    "inproceedings" | "incollection" | "conference" => "booktitle",
                    "book" | "inbook" | "proceedings" => "publisher",
                    "phdthesis" | "mastersthesis" => "school",
                    "techreport" => "institution",
                    _ => "journal",
                });
                if name == "journal" && self.kind == "misc" && !value.is_empty() {
                    // Styles print a journal only for an article.
                    self.kind = "article".into();
                }
                self.set(name, &written(&value));
            }
            Detail::Identifier => {
                let found = (!value.is_empty()).then(|| identify(&value));
                if found == Some(None) {
                    return Err(Refusal::NotAnIdentifier);
                }
                for name in ["doi", "eprint", "archiveprefix"] {
                    self.fields.remove(name);
                }
                self.identify(found.flatten().as_ref());
            }
            _ => {}
        }
        Ok(())
    }

    fn identify(&mut self, identifier: Option<&Identifier>) {
        match identifier {
            Some(Identifier::Doi(doi)) => self.set("doi", doi),
            Some(Identifier::Arxiv(id)) => {
                self.set("eprint", id);
                self.set("archiveprefix", "arXiv");
            }
            None => {}
        }
    }
}

/// Plain text as a field's value: LaTeX's own characters escaped, and braces that do not
/// pair, which would end the entry early, left out.
fn written(text: &str) -> String {
    let text = escaped(text);
    let text = text.trim_end_matches('\\');
    let paired = {
        let closed = format!("{text}}}");
        balanced(closed.as_bytes(), 0, b'}') == Some(text.len())
    };
    if paired {
        text.to_owned()
    } else {
        text.replace(['{', '}'], "")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    }
}

/// The entries of a `.bib`, with its `@string` macros written out, as a paper leaves the
/// file it was defined in.
pub fn records(bib: &str) -> Vec<Record> {
    let mut macros: HashMap<String, String> = HashMap::new();
    let mut found = Vec::new();
    for block in bib_blocks(bib) {
        if block.kind == "string" {
            for (name, value) in assignments(&bib[block.body.clone()], &macros) {
                macros.insert(name, value);
            }
        } else if let Some((key, fields)) = block.entry(bib) {
            let mut record = Record {
                kind: block.kind.clone(),
                key: key.to_owned(),
                fields: BTreeMap::new(),
            };
            for (name, value) in assignments(fields, &macros) {
                if !value.trim().is_empty() {
                    record
                        .fields
                        .entry(name)
                        .or_insert_with(|| value.trim().to_owned());
                }
            }
            found.push(record);
        }
    }
    found
}

/// `name = value` pairs, names in lower case, `#` joins and known macros written out.
fn assignments(text: &str, macros: &HashMap<String, String>) -> Vec<(String, String)> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut index = 0;
    let skip = |index: &mut usize, what: &dyn Fn(u8) -> bool| {
        while bytes.get(*index).is_some_and(|byte| what(*byte)) {
            *index += 1;
        }
    };
    let space = |byte: u8| byte.is_ascii_whitespace();
    loop {
        skip(&mut index, &|byte| space(byte) || byte == b',');
        let start = index;
        skip(&mut index, &|byte| {
            byte.is_ascii_alphanumeric() || b"_-:.+/'".contains(&byte)
        });
        let name = text[start..index].to_ascii_lowercase();
        skip(&mut index, &space);
        if name.is_empty() || bytes.get(index) != Some(&b'=') {
            return out;
        }
        index += 1;
        let mut value = String::new();
        loop {
            skip(&mut index, &space);
            match bytes.get(index) {
                Some(b'{') => {
                    let Some(end) = balanced(bytes, index + 1, b'}') else {
                        return out;
                    };
                    value.push_str(&text[index + 1..end]);
                    index = end + 1;
                }
                Some(b'"') => {
                    let Some(end) = balanced(bytes, index + 1, b'"') else {
                        return out;
                    };
                    value.push_str(&text[index + 1..end]);
                    index = end + 1;
                }
                _ => {
                    let start = index;
                    skip(&mut index, &|byte| {
                        !space(byte) && !b",#{}\"".contains(&byte)
                    });
                    let word = &text[start..index];
                    match macros.get(&word.to_ascii_lowercase()) {
                        Some(meaning) => value.push_str(meaning),
                        None => value.push_str(word),
                    }
                }
            }
            skip(&mut index, &space);
            if bytes.get(index) != Some(&b'#') {
                break;
            }
            index += 1;
        }
        out.push((name, value));
        skip(&mut index, &|byte| byte != b',');
    }
}

impl Library {
    fn take_id(&mut self) -> u32 {
        self.next = self.next.max(1) + 1;
        self.next - 1
    }

    pub fn paper(&self, id: u32) -> Option<&Paper> {
        self.papers.iter().find(|paper| paper.id == id)
    }

    fn paper_mut(&mut self, id: u32) -> Result<&mut Paper, Refusal> {
        self.papers
            .iter_mut()
            .find(|paper| paper.id == id)
            .ok_or(Refusal::Gone)
    }

    /// The paper `identifier` names: the same DOI, or the same arXiv identifier.
    pub fn find(&self, identifier: &Identifier) -> Option<&Paper> {
        let name = normal_doi(&identifier.doi());
        self.papers
            .iter()
            .find(|paper| paper.record.identities().contains(&name))
    }

    fn keys(&self, except: Option<u32>) -> HashSet<String> {
        self.papers
            .iter()
            .filter(|paper| Some(paper.id) != except)
            .map(|paper| paper.record.key.to_lowercase())
            .collect()
    }

    /// Adds a paper; its key gets a letter or number when another paper has it.
    pub fn add(&mut self, mut record: Record, file: Option<String>, now: u64) -> u32 {
        record.key = free_key(&record.key, &self.keys(None));
        let id = self.take_id();
        self.papers.push(Paper {
            id,
            record,
            added: now,
            identified: file.is_none(),
            file,
            ..Paper::default()
        });
        id
    }

    /// Adds a `.bib`'s entries, with their keywords as tags. One the library has already,
    /// by identifier or else by key and title, is left as it is. How many were added, and
    /// how many it had. One pass over each side.
    pub fn import(&mut self, records: Vec<Record>, now: u64) -> (usize, usize) {
        let same = |record: &Record| {
            (
                record.key.to_lowercase(),
                record.shown().title.unwrap_or_default().to_lowercase(),
            )
        };
        let mut identities: HashSet<String> = HashSet::new();
        let mut entries: HashSet<(String, String)> = HashSet::new();
        for paper in &self.papers {
            identities.extend(paper.record.identities());
            entries.insert(same(&paper.record));
        }
        let mut keys = self.keys(None);
        let (mut added, mut present) = (0, 0);
        for mut record in records {
            let known = record.identities();
            if known.iter().any(|name| identities.contains(name))
                || entries.contains(&same(&record))
            {
                present += 1;
                continue;
            }
            entries.insert(same(&record));
            identities.extend(known);
            record.key = free_key(&record.key, &keys);
            keys.insert(record.key.to_lowercase());
            let tags = record.fields.remove("keywords").unwrap_or_default();
            // Another manager's path to its own copy of the PDF.
            record.fields.remove("file");
            let id = self.take_id();
            self.papers.push(Paper {
                id,
                record,
                tags: tidy_tags(tags.split([',', ';'])),
                added: now,
                identified: true,
                ..Paper::default()
            });
            added += 1;
        }
        (added, present)
    }

    pub fn edit(&mut self, id: u32, detail: Detail, value: &str) -> Result<(), Refusal> {
        if detail == Detail::Key {
            let key = value.trim();
            let usable = !key.is_empty()
                && !key
                    .chars()
                    .any(|char| char.is_whitespace() || "{}(),%#~\\\"'=@".contains(char));
            if !usable {
                return Err(Refusal::KeyUnusable);
            }
            if self.keys(Some(id)).contains(&key.to_lowercase()) {
                return Err(Refusal::KeyTaken);
            }
            self.paper_mut(id)?.record.key = key.to_owned();
            return Ok(());
        }
        self.paper_mut(id)?.record.edit(detail, value)
    }

    /// The paper's PDF was read and names `identifier`, or nothing. When the library has
    /// that paper without a PDF, the PDF becomes its own and the new one goes. Which paper
    /// it is now.
    pub fn identified(&mut self, id: u32, identifier: Option<&Identifier>) -> Result<u32, Refusal> {
        let waiting = identifier
            .and_then(|identifier| self.find(identifier))
            .filter(|other| other.id != id && other.file.is_none())
            .map(|other| other.id);
        let paper = self.paper_mut(id)?;
        paper.identified = true;
        let Some(waiting) = waiting else {
            // What it was already said to be is not replaced by what its first page cites.
            if paper.record.identifier().is_none() {
                paper.record.identify(identifier);
            }
            return Ok(id);
        };
        let (file, tags, collections) = (
            paper.file.take(),
            std::mem::take(&mut paper.tags),
            std::mem::take(&mut paper.collections),
        );
        let kept = self.paper_mut(waiting)?;
        kept.file = file;
        kept.tags = tidy_tags(kept.tags.iter().chain(&tags).map(String::as_str));
        for collection in collections {
            if !kept.collections.contains(&collection) {
                kept.collections.push(collection);
            }
        }
        self.papers.retain(|paper| paper.id != id);
        Ok(waiting)
    }

    /// Fills in looked-up details. A paper that had no author yet takes the details' key
    /// too; otherwise its key stays, as documents may cite it.
    pub fn describe(&mut self, id: u32, record: Record) -> Result<(), Refusal> {
        let keys = self.keys(Some(id));
        let paper = self.paper_mut(id)?;
        let key = if paper.record.authors().is_empty() {
            free_key(&record.key, &keys)
        } else {
            paper.record.key.clone()
        };
        paper.record = Record { key, ..record };
        Ok(())
    }

    pub fn attach(&mut self, id: u32, file: String) -> Result<(), Refusal> {
        self.paper_mut(id)?.file = Some(file);
        Ok(())
    }

    pub fn remove(&mut self, id: u32) {
        self.papers.retain(|paper| paper.id != id);
    }

    pub fn tag(&mut self, id: u32, tags: &[String]) -> Result<(), Refusal> {
        self.paper_mut(id)?.tags = tidy_tags(tags.iter().map(String::as_str));
        Ok(())
    }

    /// Makes a collection, or gives the one of that name; none for a blank name.
    pub fn collect(&mut self, name: &str) -> Option<u32> {
        let name = one_line(name)?;
        if let Some(there) = self.collections.iter().find(|other| other.name == name) {
            return Some(there.id);
        }
        let id = self.take_id();
        self.collections.push(Collection { id, name });
        Some(id)
    }

    pub fn rename_collection(&mut self, id: u32, name: &str) {
        let collection = self.collections.iter_mut().find(|other| other.id == id);
        if let (Some(collection), Some(name)) = (collection, one_line(name)) {
            collection.name = name;
        }
    }

    /// Takes the collection away; its papers stay in the library.
    pub fn remove_collection(&mut self, id: u32) {
        self.collections.retain(|collection| collection.id != id);
        for paper in &mut self.papers {
            paper.collections.retain(|collection| *collection != id);
        }
    }

    /// Puts a paper in a collection, or takes it out.
    pub fn place(&mut self, id: u32, collection: u32, inside: bool) -> Result<(), Refusal> {
        let there = self.collections.iter().any(|other| other.id == collection);
        let paper = self.paper_mut(id)?;
        paper.collections.retain(|other| *other != collection);
        if inside && there {
            paper.collections.push(collection);
        }
        Ok(())
    }

    /// The papers of a collection, or all of them, as a `.bib` with tags as keywords.
    pub fn bibtex(&self, collection: Option<u32>) -> String {
        self.papers
            .iter()
            .filter(|paper| collection.is_none_or(|id| paper.collections.contains(&id)))
            .map(|paper| {
                let mut record = paper.record.clone();
                record.set("keywords", &written(&paper.tags.join(", ")));
                format!("{}\n", record.bibtex())
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}

fn one_line(text: &str) -> Option<String> {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!line.is_empty()).then_some(line)
}

/// Each tag once, whatever its letter case, in the order given.
fn tidy_tags<'a>(tags: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut seen = HashSet::new();
    tags.filter_map(one_line)
        .filter(|tag| seen.insert(tag.to_lowercase()))
        .collect()
}

/// `base`, or with the first free letter (then number) after it. `taken` is in lower case.
fn free_key(base: &str, taken: &HashSet<String>) -> String {
    let base = if base.is_empty() { "paper" } else { base };
    let free = |key: &String| !taken.contains(&key.to_lowercase());
    std::iter::once(base.to_owned())
        .chain(('b'..='z').map(|letter| format!("{base}{letter}")))
        .chain((2..).map(|number| format!("{base}{number}")))
        .find(free)
        .unwrap_or_else(|| base.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BIB: &str = "@string{jcp = \"J. Chem.\"}\n@article{smith,\n  title = {A {DNA} Study},\n  author = {Smith, Ada and G\\\"odel, Kurt},\n  journal = jcp # { Phys.},\n  month = jan,\n  year = 2020,\n  doi = {10.1000/ABC},\n  keywords = {Biology, methods; biology},\n  file = {:/x.pdf:PDF}\n}\n@misc{smith, title = {Another}, eprint = {1706.03762}}\n";

    #[test]
    fn importing_twice_adds_each_paper_once() {
        let mut library = Library::default();
        assert_eq!(library.import(records(BIB), 5), (2, 0));
        assert_eq!(library.import(records(BIB), 6), (0, 2));
        let first = &library.papers[0];
        assert_eq!(first.tags, ["Biology", "methods"]);
        assert_eq!(first.record.fields["journal"], "J. Chem. Phys.");
        // Accents are read as marks on their letters.
        assert_eq!(first.record.authors(), "Smith, Ada; Go\u{308}del, Kurt");
        assert!(!first.record.fields.contains_key("file"));
        assert!(first.record.bibtex().contains("  month = jan,\n"));
        // The other paper had the same key.
        assert_eq!(library.papers[1].record.key, "smithb");
        let arxiv = identify("arXiv:1706.03762").unwrap();
        assert_eq!(library.find(&arxiv).unwrap().id, library.papers[1].id);
        assert_eq!(
            library.find(&identify("10.1000/abc").unwrap()).unwrap().id,
            first.id
        );
    }

    #[test]
    fn what_is_exported_reads_back_the_same() {
        let mut library = Library::default();
        library.import(records(BIB), 5);
        let mut again = Library::default();
        again.import(records(&library.bibtex(None)), 5);
        assert_eq!(library, again);
    }

    #[test]
    fn plain_edits_become_values_latex_can_read() {
        let mut library = Library::default();
        library.import(records(BIB), 5);
        let id = library.papers[0].id;
        // Unchanged as shown, so the braces that keep its capitals stay.
        library.edit(id, Detail::Title, "A DNA Study").unwrap();
        assert_eq!(
            library.paper(id).unwrap().record.fields["title"],
            "A {DNA} Study"
        );
        let more = format!("{}; Lee, Bo", library.paper(id).unwrap().record.authors());
        library.edit(id, Detail::Authors, &more).unwrap();
        assert_eq!(
            library.paper(id).unwrap().record.fields["author"],
            "Smith, Ada and G\\\"odel, Kurt and Lee, Bo"
        );
        library.edit(id, Detail::Title, "Cats & } dogs").unwrap();
        library
            .edit(id, Detail::Authors, "Lee, Bo; ; {CERN}")
            .unwrap();
        let record = &library.paper(id).unwrap().record;
        assert_eq!(record.fields["title"], "Cats \\& dogs");
        assert_eq!(record.fields["author"], "Lee, Bo and {CERN}");
        assert_eq!(records(&record.bibtex()), std::slice::from_ref(record));

        assert_eq!(
            library.edit(id, Detail::Key, "SMITHB"),
            Err(Refusal::KeyTaken)
        );
        assert_eq!(
            library.edit(id, Detail::Key, "a b"),
            Err(Refusal::KeyUnusable)
        );
        assert_eq!(
            library.edit(id, Detail::Identifier, "nonsense"),
            Err(Refusal::NotAnIdentifier)
        );
        library.edit(id, Detail::Identifier, "").unwrap();
        assert_eq!(library.paper(id).unwrap().record.identifier(), None);
    }

    #[test]
    fn a_pdf_joins_the_paper_it_turns_out_to_be() {
        let mut library = Library::default();
        library.import(records(BIB), 5);
        let known = library.papers[0].id;
        let topic = library.collect(" My  topic ").unwrap();
        let pdf = library.add(
            Record::untitled("a_study"),
            Some("Papers/a/a.pdf".into()),
            9,
        );
        library.place(pdf, topic, true).unwrap();
        assert!(!library.paper(pdf).unwrap().identified);
        let doi = identify("10.1000/abc").unwrap();
        assert_eq!(library.identified(pdf, Some(&doi)), Ok(known));
        assert!(library.paper(pdf).is_none());
        let paper = library.paper(known).unwrap();
        assert_eq!(paper.file.as_deref(), Some("Papers/a/a.pdf"));
        assert_eq!(paper.collections, [topic]);
        assert_eq!(paper.record.key, "smith");
        library.remove_collection(topic);
        assert!(library.paper(known).unwrap().collections.is_empty());
    }

    #[test]
    fn looked_up_details_name_a_new_paper_but_keep_a_cited_key() {
        let mut library = Library::default();
        let id = library.add(Record::untitled("scan_01"), Some("p.pdf".into()), 1);
        assert_eq!(
            library.paper(id).unwrap().record.shown().title.as_deref(),
            Some("scan 01")
        );
        let found = records("@article{lee2021, author = {Lee, Bo}, title = {T}}").remove(0);
        library.describe(id, found.clone()).unwrap();
        assert_eq!(library.paper(id).unwrap().record.key, "lee2021");
        library.edit(id, Detail::Key, "mine").unwrap();
        library.describe(id, found).unwrap();
        assert_eq!(library.paper(id).unwrap().record.key, "mine");
    }
}
