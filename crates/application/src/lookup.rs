//! A BibTeX entry from a DOI or an arXiv identifier: what the user typed, read as one of
//! them, and the entry the registry sends, tidied for a library. No I/O: an adapter
//! fetches the entry from doi.org, which answers for arXiv papers as well (each has the
//! DOI `10.48550/arXiv.<id>`).

use crate::projects::{balanced, bib_blocks, surname};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Identifier {
    Doi(String),
    /// A new-style (`1706.03762`) or old-style (`hep-th/9901001`) identifier, without
    /// its version.
    Arxiv(String),
}

impl Identifier {
    /// The DOI doi.org resolves.
    pub fn doi(&self) -> String {
        match self {
            Identifier::Doi(doi) => doi.clone(),
            Identifier::Arxiv(id) => format!("10.48550/arXiv.{id}"),
        }
    }
}

/// Reads a DOI or an arXiv identifier, bare or as a link: `10.1145/359545.359563`,
/// `doi:…`, `https://doi.org/…`, `1706.03762v5`, `arXiv:1706.03762`,
/// `https://arxiv.org/abs/…` or `…/pdf/….pdf`.
pub fn identify(input: &str) -> Option<Identifier> {
    let text = input.trim().trim_end_matches(['.', ',', ';']);
    let lower = text.to_ascii_lowercase();
    const DOI_LINKS: [&str; 6] = [
        "https://doi.org/",
        "http://doi.org/",
        "https://dx.doi.org/",
        "http://dx.doi.org/",
        "doi.org/",
        "doi:",
    ];
    const ARXIV_LINKS: [&str; 7] = [
        "https://arxiv.org/abs/",
        "http://arxiv.org/abs/",
        "https://arxiv.org/pdf/",
        "http://arxiv.org/pdf/",
        "arxiv.org/abs/",
        "arxiv.org/pdf/",
        "arxiv:",
    ];
    if let Some(prefix) = DOI_LINKS.iter().find(|prefix| lower.starts_with(*prefix)) {
        return doi(&unescaped(text[prefix.len()..].trim()));
    }
    if let Some(prefix) = ARXIV_LINKS.iter().find(|prefix| lower.starts_with(*prefix)) {
        return arxiv(&text[prefix.len()..]);
    }
    doi(text).or_else(|| arxiv(text))
}

fn doi(text: &str) -> Option<Identifier> {
    // An arXiv DOI names an arXiv paper.
    const ARXIV_DOI: &str = "10.48550/arxiv.";
    if text
        .get(..ARXIV_DOI.len())
        .is_some_and(|start| start.eq_ignore_ascii_case(ARXIV_DOI))
    {
        return arxiv(&text[ARXIV_DOI.len()..]);
    }
    let (prefix, suffix) = text.split_once('/')?;
    let registrant = prefix.strip_prefix("10.")?;
    let valid = (4..=9).contains(&registrant.len())
        && registrant
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'.')
        && !suffix.is_empty()
        && !suffix.chars().any(char::is_whitespace);
    valid.then(|| Identifier::Doi(text.to_owned()))
}

fn arxiv(text: &str) -> Option<Identifier> {
    let text = text.trim().trim_end_matches('/');
    let text = text.strip_suffix(".pdf").unwrap_or(text);
    // Without its version: the DOI names the paper, not one revision.
    let text = match text.rfind('v') {
        Some(at)
            if at > 0
                && text[at + 1..].bytes().all(|b| b.is_ascii_digit())
                && at + 1 < text.len() =>
        {
            &text[..at]
        }
        _ => text,
    };
    let new_style = text.split_once('.').is_some_and(|(month, number)| {
        month.len() == 4
            && month.bytes().all(|byte| byte.is_ascii_digit())
            && (4..=5).contains(&number.len())
            && number.bytes().all(|byte| byte.is_ascii_digit())
    });
    let old_style = text.split_once('/').is_some_and(|(archive, number)| {
        let archive = archive.split_once('.').map_or(archive, |(name, _)| name);
        !archive.is_empty()
            && archive
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte == b'-')
            && number.len() == 7
            && number.bytes().all(|byte| byte.is_ascii_digit())
    });
    (new_style || old_style).then(|| Identifier::Arxiv(text.to_owned()))
}

/// `%2F` and the like, as a pasted link may have them.
fn unescaped(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let hex = |at: usize| (bytes.get(at).copied().map(char::from)?).to_digit(16);
        if bytes[index] == b'%' {
            if let (Some(high), Some(low)) = (hex(index + 1), hex(index + 2)) {
                out.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_owned())
}

/// An entry ready to add: its key (which the library may still change to keep keys
/// unique) and its text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TidyEntry {
    pub key: String,
    pub text: String,
    pub doi: String,
}

/// The fields a library keeps, in the order they are written; registries send more
/// (ISSN, keywords, licence) than a bibliography uses.
pub(crate) const KEPT: [&str; 25] = [
    "author",
    "editor",
    "title",
    "journal",
    "booktitle",
    "series",
    "edition",
    "volume",
    "number",
    "chapter",
    "pages",
    "publisher",
    "school",
    "institution",
    "organization",
    "address",
    "howpublished",
    "year",
    "month",
    "note",
    "isbn",
    "doi",
    "url",
    "eprint",
    "archiveprefix",
];
pub(crate) const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

/// The registry's entry as a library wants it: standard fields only, in a fixed order;
/// the key `surnameYEAR`; months as BibTeX's month names; page ranges with `--`; words
/// with capitals inside them (`LaTeX`, `DNA`) braced so styles keep them; `&`, `%` and
/// `#` escaped for LaTeX; markup some registries put in titles taken out. An arXiv
/// paper is a `@misc` that names its identifier where every style shows it.
pub fn tidy(bibtex: &str, id: &Identifier) -> Option<TidyEntry> {
    let (kind, fields) = bib_blocks(bibtex).find_map(|block| {
        let (_, fields) = block.entry(bibtex)?;
        Some((block.kind, fields))
    })?;
    let mut values: Vec<(String, String)> = Vec::new();
    for (name, value) in entry_fields(fields) {
        let name = name.to_ascii_lowercase();
        if KEPT.contains(&name.as_str())
            && !value.trim().is_empty()
            && !values.iter().any(|(seen, _)| *seen == name)
        {
            values.push((name, value.trim().to_owned()));
        }
    }
    let doi = id.doi();
    let get = |values: &[(String, String)], name: &str| {
        values
            .iter()
            .find(|(seen, _)| seen == name)
            .map(|(_, value)| value.clone())
    };
    let mut kind = kind;
    if let Identifier::Arxiv(arxiv) = id {
        kind = "misc".into();
        values.retain(|(name, _)| !matches!(name.as_str(), "publisher" | "journal" | "url"));
        values.push(("howpublished".into(), format!("arXiv:{arxiv}")));
        values.push(("eprint".into(), arxiv.clone()));
        values.push(("archiveprefix".into(), "arXiv".into()));
    }
    // The DOI as asked for; a link that only repeats it is dropped.
    let doi_link =
        get(&values, "url").is_some_and(|url| url.to_ascii_lowercase().contains("doi.org/"));
    values.retain(|(name, _)| name != "doi" && !(name == "url" && doi_link));
    values.push(("doi".into(), doi.clone()));

    let mut lines = Vec::new();
    for name in KEPT {
        let Some(value) = get(&values, name) else {
            continue;
        };
        let written = match name {
            "month" => match month(&value) {
                Some(month) => {
                    lines.push(format!("  month = {month}"));
                    continue;
                }
                None => escaped(&value),
            },
            "pages" => escaped(&value)
                .replace(['–', '—'], "--")
                .replace("---", "--"),
            "title" | "booktitle" => protected(&escaped(&untagged(&value))),
            "doi" | "url" | "eprint" => value,
            _ => escaped(&untagged(&value)),
        };
        let written = if name == "pages" && !written.contains("--") {
            single_dash(&written)
        } else {
            written
        };
        let name = if name == "archiveprefix" {
            "archivePrefix"
        } else {
            name
        };
        lines.push(format!("  {name} = {{{written}}}"));
    }
    let key = key(
        get(&values, "author")
            .or_else(|| get(&values, "editor"))
            .as_deref(),
        get(&values, "title").as_deref(),
        get(&values, "year").as_deref(),
    );
    let text = format!("@{kind}{{{key},\n{}\n}}", lines.join(",\n"));
    Some(TidyEntry { key, text, doi })
}

/// The fields of an entry, values as written inside their braces or quotes (a bare
/// number or macro as is). A value joined with `#` keeps only its first part.
fn entry_fields(fields: &str) -> Vec<(String, String)> {
    let bytes = fields.as_bytes();
    let mut out = Vec::new();
    let mut index = 0;
    let skip = |index: &mut usize, what: &dyn Fn(u8) -> bool| {
        while bytes.get(*index).is_some_and(|byte| what(*byte)) {
            *index += 1;
        }
    };
    loop {
        skip(&mut index, &|byte| {
            byte.is_ascii_whitespace() || byte == b','
        });
        let start = index;
        skip(&mut index, &|byte| {
            byte.is_ascii_alphanumeric() || b"_-:.".contains(&byte)
        });
        if index == start {
            break;
        }
        let name = fields[start..index].to_owned();
        skip(&mut index, &|byte| byte.is_ascii_whitespace());
        if bytes.get(index) != Some(&b'=') {
            break;
        }
        index += 1;
        skip(&mut index, &|byte| byte.is_ascii_whitespace());
        let value = match bytes.get(index) {
            Some(b'{') => {
                let Some(end) = balanced(bytes, index + 1, b'}') else {
                    break;
                };
                let value = fields[index + 1..end].to_owned();
                index = end + 1;
                value
            }
            Some(b'"') => {
                let mut end = index + 1;
                let mut depth = 0usize;
                while let Some(&byte) = bytes.get(end) {
                    match byte {
                        b'{' => depth += 1,
                        b'}' => depth = depth.saturating_sub(1),
                        b'"' if depth == 0 => break,
                        _ => {}
                    }
                    end += 1;
                }
                let value = fields[index + 1..end.min(fields.len())].to_owned();
                index = end + 1;
                value
            }
            _ => {
                let start = index;
                skip(&mut index, &|byte| {
                    byte != b',' && byte != b'#' && byte != b'}'
                });
                fields[start..index].trim().to_owned()
            }
        };
        // The rest of a `#` joined value.
        skip(&mut index, &|byte| byte != b',');
        out.push((name, value));
    }
    out
}

/// BibTeX's name for a month written as a name, an abbreviation or a number.
fn month(value: &str) -> Option<&'static str> {
    let lower = value.trim().to_ascii_lowercase();
    if let Ok(number) = lower.parse::<usize>() {
        return (1..=12).contains(&number).then(|| MONTHS[number - 1]);
    }
    MONTHS
        .iter()
        .copied()
        .find(|month| lower.len() >= 3 && lower.starts_with(month))
}

/// `12-19` as `12--19`; anything else as it is.
fn single_dash(pages: &str) -> String {
    match pages.split_once('-') {
        Some((first, last)) if !first.is_empty() && !last.is_empty() && !last.contains('-') => {
            format!("{}--{}", first.trim(), last.trim())
        }
        _ => pages.to_owned(),
    }
}

/// Without the HTML or JATS tags some registries put in titles, and with their entities
/// read.
fn untagged(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut in_tag = false;
    for char in value.chars() {
        match char {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            char if !in_tag => out.push(char),
            _ => {}
        }
    }
    out.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&amp;", "&")
}

/// `&`, `%` and `#` escaped, as LaTeX would otherwise read them as commands.
pub(crate) fn escaped(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut previous = ' ';
    for char in value.chars() {
        if matches!(char, '&' | '%' | '#') && previous != '\\' {
            out.push('\\');
        }
        out.push(char);
        previous = char;
    }
    out
}

/// Words with a capital after their first letter braced, so a style that changes a
/// title's case keeps `LaTeX`, `DNA` or `iPhone` as written. Text already in braces, and
/// commands, are left alone.
pub(crate) fn protected(title: &str) -> String {
    let mut out = String::with_capacity(title.len() + 8);
    let mut depth = 0usize;
    let mut word = String::new();
    let flush = |word: &mut String, out: &mut String| {
        let core_start = word.find(|char: char| char.is_alphanumeric());
        let core_end = word.rfind(|char: char| char.is_alphanumeric());
        match (core_start, core_end) {
            (Some(start), Some(end)) if !word.contains('\\') => {
                let end = end + word[end..].chars().next().map_or(1, char::len_utf8);
                let core = &word[start..end];
                if core.chars().skip(1).any(char::is_uppercase) {
                    out.push_str(&word[..start]);
                    out.push('{');
                    out.push_str(core);
                    out.push('}');
                    out.push_str(&word[end..]);
                } else {
                    out.push_str(word);
                }
            }
            _ => out.push_str(word),
        }
        word.clear();
    };
    for char in title.chars() {
        match char {
            '{' => {
                flush(&mut word, &mut out);
                depth += 1;
                out.push(char);
            }
            '}' => {
                depth = depth.saturating_sub(1);
                out.push(char);
            }
            _ if depth > 0 => out.push(char),
            char if char.is_whitespace() => {
                flush(&mut word, &mut out);
                out.push(char);
            }
            char => word.push(char),
        }
    }
    flush(&mut word, &mut out);
    out
}

/// `surnameYEAR` in plain ASCII letters: `lamport1978`, `godel1931`. Without an author,
/// the title's first word stands in; without either, `ref`.
pub(crate) fn key(names: Option<&str>, title: Option<&str>, year: Option<&str>) -> String {
    let first = names
        .and_then(|names| names.split(" and ").next())
        .and_then(surname)
        .map(|name| ascii(&name))
        .filter(|name| !name.is_empty());
    let first = first.or_else(|| {
        title.and_then(|title| {
            title
                .split_whitespace()
                .map(ascii)
                .find(|word| word.len() > 3)
        })
    });
    let year: String = year
        .unwrap_or_default()
        .chars()
        .filter(char::is_ascii_digit)
        .take(4)
        .collect();
    format!("{}{year}", first.unwrap_or_else(|| "ref".into()))
}

/// Lower-case ASCII letters, with accents taken off the Latin letters that have them.
fn ascii(text: &str) -> String {
    let mut out = String::new();
    for char in text.chars() {
        let plain = match char {
            'à'..='å' | 'À'..='Å' | 'ā' | 'ă' | 'ą' => "a",
            'æ' | 'Æ' => "ae",
            'ç' | 'Ç' | 'ć' | 'č' => "c",
            'ď' | 'đ' => "d",
            'è'..='ë' | 'È'..='Ë' | 'ē' | 'ė' | 'ę' | 'ě' => "e",
            'ì'..='ï' | 'Ì'..='Ï' | 'ī' | 'į' | 'ı' => "i",
            'ł' | 'Ł' | 'ľ' => "l",
            'ñ' | 'Ñ' | 'ń' | 'ň' => "n",
            'ò'..='ö' | 'ø' | 'Ò'..='Ö' | 'Ø' | 'ō' | 'ő' => "o",
            'œ' | 'Œ' => "oe",
            'ř' | 'ŕ' => "r",
            'ß' => "ss",
            'ś' | 'š' | 'ş' | 'Š' | 'Ś' => "s",
            'ť' | 'ţ' => "t",
            'ù'..='ü' | 'Ù'..='Ü' | 'ū' | 'ů' | 'ű' => "u",
            'ý' | 'ÿ' | 'Ý' => "y",
            'ź' | 'ż' | 'ž' | 'Ž' => "z",
            char if char.is_ascii_alphanumeric() => {
                out.push(char.to_ascii_lowercase());
                continue;
            }
            _ => continue,
        };
        out.push_str(plain);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dois_and_arxiv_identifiers_are_read_bare_or_as_links() {
        let doi = |text: &str| Some(Identifier::Doi(text.into()));
        let arxiv = |text: &str| Some(Identifier::Arxiv(text.into()));
        assert_eq!(
            identify(" 10.1145/359545.359563 "),
            doi("10.1145/359545.359563")
        );
        assert_eq!(
            identify("doi:10.1145/359545.359563."),
            doi("10.1145/359545.359563")
        );
        assert_eq!(
            identify("https://doi.org/10.1000%2Fxyz"),
            doi("10.1000/xyz")
        );
        assert_eq!(identify("1706.03762v5"), arxiv("1706.03762"));
        assert_eq!(identify("arXiv:1706.03762"), arxiv("1706.03762"));
        assert_eq!(
            identify("https://arxiv.org/pdf/2401.12345v2.pdf"),
            arxiv("2401.12345")
        );
        assert_eq!(
            identify("https://arxiv.org/abs/hep-th/9901001"),
            arxiv("hep-th/9901001")
        );
        assert_eq!(identify("10.48550/arXiv.1706.03762"), arxiv("1706.03762"));
        assert_eq!(identify("Attention is all you need"), None);
        assert_eq!(identify("10.12/x"), None);
        assert_eq!(
            Identifier::Arxiv("1706.03762".into()).doi(),
            "10.48550/arXiv.1706.03762"
        );
    }

    #[test]
    fn a_crossref_entry_keeps_the_standard_fields_written_for_bibtex() {
        // As doi.org sent it in December 2026.
        let sent = " @article{Lamport_1978, title={Time, clocks, and the ordering of events in a distributed system}, volume={21}, ISSN={1557-7317}, url={http://dx.doi.org/10.1145/359545.359563}, DOI={10.1145/359545.359563}, number={7}, journal={Communications of the ACM}, publisher={Association for Computing Machinery (ACM)}, author={Lamport, Leslie}, year={1978}, month=July, pages={558–565} }\n";
        let entry = tidy(sent, &Identifier::Doi("10.1145/359545.359563".into())).unwrap();
        assert_eq!(entry.key, "lamport1978");
        assert_eq!(
            entry.text,
            "@article{lamport1978,
  author = {Lamport, Leslie},
  title = {Time, clocks, and the ordering of events in a distributed system},
  journal = {Communications of the ACM},
  volume = {21},
  number = {7},
  pages = {558--565},
  publisher = {Association for Computing Machinery (ACM)},
  year = {1978},
  month = jul,
  doi = {10.1145/359545.359563}
}"
        );
    }

    #[test]
    fn an_arxiv_paper_is_a_misc_entry_that_names_its_identifier() {
        let sent = "@misc{https://doi.org/10.48550/arxiv.1706.03762,\n  doi = {10.48550/ARXIV.1706.03762},\n  url = {https://arxiv.org/abs/1706.03762},\n  author = {Vaswani, Ashish and Shazeer, Noam},\n  keywords = {Computation and Language (cs.CL)},\n  title = {Attention Is All You Need for {BERT} and GPUs \\& R&D},\n  publisher = {arXiv},\n  year = {2017},\n  copyright = {arXiv.org perpetual, non-exclusive license}\n}\n";
        let entry = tidy(sent, &Identifier::Arxiv("1706.03762".into())).unwrap();
        assert_eq!(
            entry.text,
            "@misc{vaswani2017,
  author = {Vaswani, Ashish and Shazeer, Noam},
  title = {Attention Is All You Need for {BERT} and {GPUs} \\& R\\&D},
  howpublished = {arXiv:1706.03762},
  year = {2017},
  doi = {10.48550/arXiv.1706.03762},
  eprint = {1706.03762},
  archivePrefix = {arXiv}
}"
        );
    }

    #[test]
    fn keys_fall_back_to_the_title_and_take_accents_off() {
        assert_eq!(
            key(Some("G{\\\"o}del, Kurt"), None, Some("1931")),
            "godel1931"
        );
        assert_eq!(key(Some("Émile Zola"), None, None), "zola");
        assert_eq!(
            key(None, Some("On the electrodynamics"), Some("1905")),
            "electrodynamics1905"
        );
        assert_eq!(key(Some("王 小明"), Some("的"), None), "ref");
        assert_eq!(
            protected("E. coli and DNA in iPhone-era {LaTeX}"),
            "E. coli and {DNA} in {iPhone-era} {LaTeX}"
        );
        assert_eq!(
            untagged("<i>E. coli</i> &amp; friends"),
            "E. coli & friends"
        );
    }
}
