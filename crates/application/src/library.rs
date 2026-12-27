//! Citing a paper from the literature library, or an entry of another `.bib`, copies the
//! entry into the document's own `.bib`, so the document still compiles wherever it is
//! sent.
use crate::projects::{bib_blocks, BibBlock};
use std::collections::HashSet;

/// What citing a key from another `.bib` needs done to the paper's own.
#[derive(Debug, PartialEq, Eq)]
pub enum Adoption {
    /// The paper's `.bib` already has an entry with this key (in any letter case).
    Present,
    /// The other `.bib` has no entry with this key.
    Missing,
    /// Text to add at the end of the paper's `.bib`: the entry, after the `@string`
    /// macros it uses that the paper's `.bib` lacks, in the paper's line endings.
    Append(String),
}

/// How `target` comes to define `key` as `source` does. The entry and macros are copied
/// as written; nothing else in either file changes.
pub fn adopt(source: &str, key: &str, target: &str) -> Adoption {
    let folded = key.to_lowercase();
    let entry_key =
        |text: &str, block: &BibBlock| block.entry(text).map(|(key, _)| key.to_lowercase());
    if bib_blocks(target).any(|block| entry_key(target, &block).as_deref() == Some(&folded)) {
        return Adoption::Present;
    }
    let mut blocks = bib_blocks(source);
    let entry = blocks
        .find(|block| block.entry(source).is_some_and(|(found, _)| found == key))
        .or_else(|| {
            bib_blocks(source).find(|block| entry_key(source, block).as_deref() == Some(&folded))
        });
    let Some(entry) = entry else {
        return Adoption::Missing;
    };
    let defined: HashSet<String> = macros(target).map(|(name, _)| name).collect();
    let available: Vec<(String, BibBlock)> = macros(source).collect();
    // Macros may use other macros; each is looked at once.
    let mut wanted: HashSet<String> = HashSet::new();
    let mut queue = macro_uses(&source[entry.body.clone()]);
    while let Some(name) = queue.pop() {
        if defined.contains(&name) || wanted.contains(&name) {
            continue;
        }
        if let Some((_, block)) = available.iter().find(|(known, _)| *known == name) {
            wanted.insert(name);
            queue.extend(macro_uses(&source[block.body.clone()]));
        }
    }
    let newline = if target.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let written = |span: std::ops::Range<usize>| {
        let text = source[span].replace("\r\n", "\n");
        if newline == "\n" {
            text
        } else {
            text.replace('\n', newline)
        }
    };
    let parts: Vec<String> = available
        .iter()
        .filter(|(name, _)| wanted.contains(name))
        .map(|(_, block)| written(block.span.clone()))
        .chain([written(entry.span)])
        .collect();
    // A blank line between the paper's last text and what is added, as between entries.
    let ending = target.len() - target.trim_end_matches(['\r', '\n']).len();
    let lead = if target.trim().is_empty() {
        0
    } else {
        2usize.saturating_sub(target[target.len() - ending..].matches('\n').count())
    };
    let mut text = newline.repeat(lead);
    text.push_str(&parts.join(&newline.repeat(2)));
    text.push_str(newline);
    Adoption::Append(text)
}

/// The `@string` macros of a `.bib`, by lower-case name, in order.
fn macros(text: &str) -> impl Iterator<Item = (String, BibBlock)> + '_ {
    bib_blocks(text)
        .filter(|block| block.kind == "string")
        .filter_map(|block| {
            let name = text[block.body.clone()].split_once('=')?.0.trim();
            (!name.is_empty()).then(|| (name.to_lowercase(), block))
        })
}

/// The macro names a block's values use: bare words after `=` or `#`, outside braces
/// and quotes. Numbers are not names.
fn macro_uses(body: &str) -> Vec<String> {
    let bytes = body.as_bytes();
    let mut uses = Vec::new();
    let (mut depth, mut quoted) = (0usize, false);
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'{' => depth += 1,
            b'}' => depth = depth.saturating_sub(1),
            b'"' if depth == 0 => quoted = !quoted,
            b'=' | b'#' if depth == 0 && !quoted => {
                let mut end = index + 1;
                while bytes.get(end).is_some_and(u8::is_ascii_whitespace) {
                    end += 1;
                }
                let start = end;
                while bytes
                    .get(end)
                    .is_some_and(|byte| byte.is_ascii_alphanumeric() || b"_-:.+/'".contains(byte))
                {
                    end += 1;
                }
                if end > start && !bytes[start].is_ascii_digit() {
                    uses.push(body[start..end].to_lowercase());
                }
                index = end;
                continue;
            }
            _ => {}
        }
        index += 1;
    }
    uses
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn citing_from_another_bib_copies_the_entry_and_the_macros_it_uses() {
        let library = "% mine\n@string{jcp = \"J. Chem. \" # phys}\n@string{phys = \"Phys.\"}\n@string{unused = \"U\"}\n\n@article{Smith2020,\n  title = {A {Study}, with = signs},\n  journal = jcp,\n  month = jan,\n  year = 2020\n}\n@book{other, title = {B}}\n";
        let paper = "@book{mine, title={M}}";
        let Adoption::Append(added) = adopt(library, "Smith2020", paper) else {
            panic!("expected an append");
        };
        assert_eq!(
            added,
            "\n\n@string{jcp = \"J. Chem. \" # phys}\n\n@string{phys = \"Phys.\"}\n\n@article{Smith2020,\n  title = {A {Study}, with = signs},\n  journal = jcp,\n  month = jan,\n  year = 2020\n}\n"
        );
        // A macro the paper defines already is not copied again; keys match in any case.
        let defined = "@STRING{JCP = \"Journal\"}\n";
        let Adoption::Append(added) = adopt(library, "smith2020", defined) else {
            panic!("expected an append");
        };
        assert!(added.starts_with("\n@article{Smith2020,") && !added.contains("@string"));
        assert_eq!(
            adopt(library, "SMITH2020", added.as_str()),
            Adoption::Present
        );
        assert_eq!(adopt(library, "absent", paper), Adoption::Missing);
    }

    #[test]
    fn added_text_follows_the_papers_line_endings_and_spacing() {
        let library = "@book{b,\n  title = {B}\n}\n";
        assert_eq!(
            adopt(library, "b", "@book{a, title={A}}\r\n"),
            Adoption::Append("\r\n@book{b,\r\n  title = {B}\r\n}\r\n".into())
        );
        assert_eq!(
            adopt(library, "b", ""),
            Adoption::Append("@book{b,\n  title = {B}\n}\n".into())
        );
        assert_eq!(
            adopt(library, "b", "@book{a, title={A}}\n\n\n"),
            Adoption::Append("@book{b,\n  title = {B}\n}\n".into())
        );
    }
}
