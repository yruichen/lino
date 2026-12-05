//! A paper's Markdown note: `paper.md` beside `paper.pdf`. Text highlighted while reading
//! goes into it as a quote that links back to its page (decision 0022). The note is an
//! ordinary document the reader edits; Lino only ever adds to its end.
use std::path::{Path, PathBuf};

/// `Smith 2020.md` beside `Smith 2020.pdf`.
pub fn note_file(pdf: &Path) -> Option<PathBuf> {
    pdf.file_stem()?;
    Some(pdf.with_extension("md"))
}

/// What a new note starts with: the paper's name and a link to the PDF.
pub fn note_start(pdf_name: &str) -> String {
    let title = Path::new(pdf_name)
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_else(|| pdf_name.to_owned());
    format!(
        "# {}\n\nNotes on [{}]({}).\n",
        escape(&title),
        escape(pdf_name),
        destination(pdf_name)
    )
}

/// The quote a highlight adds: the marked words as one paragraph, then a link to their
/// page that opens the PDF there.
pub fn quote(text: &str, pdf_name: &str, page: u32) -> String {
    format!(
        "> {} ([p. {page}]({}#page={page}))\n",
        escape(&tidy(text)),
        destination(pdf_name)
    )
}

/// What goes before a block added to `existing` so it starts a paragraph of its own.
pub fn separator(existing: &str) -> &'static str {
    if existing.is_empty() || existing.ends_with("\n\n") {
        ""
    } else if existing.ends_with('\n') {
        "\n"
    } else {
        "\n\n"
    }
}

/// The page a link's `#page=N` fragment names.
pub fn linked_page(fragment: &str) -> Option<u32> {
    fragment
        .split('&')
        .find_map(|part| part.strip_prefix("page="))
        .and_then(|page| page.parse().ok())
        .filter(|page| *page >= 1)
}

/// Lines the PDF broke joined into one: a word split by a hyphen at a line's end is
/// joined back, and runs of spaces become one.
fn tidy(text: &str) -> String {
    let mut joined = String::with_capacity(text.len());
    let mut lines = text.lines().map(str::trim).filter(|line| !line.is_empty());
    let mut previous: Option<&str> = lines.next();
    if let Some(first) = previous {
        joined.push_str(first);
    }
    for line in lines {
        let split_word = previous.is_some_and(|before| {
            before.ends_with('-')
                && before[..before.len() - 1]
                    .chars()
                    .last()
                    .is_some_and(char::is_alphabetic)
        }) && line.chars().next().is_some_and(char::is_lowercase);
        if split_word {
            joined.pop();
        } else {
            joined.push(' ');
        }
        joined.push_str(line);
        previous = Some(line);
    }
    joined.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Characters that would otherwise read as Markdown, inline math or HTML.
fn escape(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for (index, c) in text.char_indices() {
        let starts_block = index == 0 && matches!(c, '#' | '>' | '-' | '+' | '=');
        if starts_block
            || matches!(
                c,
                '\\' | '*' | '_' | '[' | ']' | '`' | '<' | '>' | '$' | '~' | '|'
            )
        {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
}

/// A link destination for a file beside the note: the name with the characters a
/// destination cannot hold written as `%XX`.
fn destination(name: &str) -> String {
    let mut encoded = String::with_capacity(name.len());
    for c in name.chars() {
        match c {
            ' ' | '(' | ')' | '<' | '>' | '#' | '%' | '?' | '\\' | '"' | '[' | ']' | '`' => {
                encoded.push_str(&format!("%{:02X}", c as u32))
            }
            c if c.is_control() => {
                let mut buffer = [0; 4];
                for byte in c.encode_utf8(&mut buffer).bytes() {
                    encoded.push_str(&format!("%{byte:02X}"));
                }
            }
            c => encoded.push(c),
        }
    }
    encoded
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_note_sits_beside_the_pdf_under_its_name() {
        assert_eq!(
            note_file(Path::new("/papers/Smith 2020.v2.pdf")).unwrap(),
            Path::new("/papers/Smith 2020.v2.md")
        );
        assert_eq!(
            note_start("Smith 2020.pdf"),
            "# Smith 2020\n\nNotes on [Smith 2020.pdf](Smith%202020.pdf).\n"
        );
    }

    #[test]
    fn a_quote_joins_broken_lines_and_links_to_its_page() {
        assert_eq!(
            quote(
                "Lorem ipsum vesti-\nbulum ut,\n  placerat  ac.\n",
                "A (2020).pdf",
                8
            ),
            "> Lorem ipsum vestibulum ut, placerat ac. ([p. 8](A%20%282020%29.pdf#page=8))\n"
        );
        // A hyphenated name keeps its hyphen across a line break.
        assert_eq!(
            quote("Navier-\nStokes", "a.pdf", 1),
            "> Navier- Stokes ([p. 1](a.pdf#page=1))\n"
        );
    }

    #[test]
    fn quoted_text_cannot_become_markup_or_math() {
        assert_eq!(
            quote("# costs $5 and *a* [b] <i>", "a.pdf", 2),
            "> \\# costs \\$5 and \\*a\\* \\[b\\] \\<i\\> ([p. 2](a.pdf#page=2))\n"
        );
    }

    #[test]
    fn blocks_start_a_paragraph_and_links_name_a_page() {
        assert_eq!(separator(""), "");
        assert_eq!(separator("# A\n\n"), "");
        assert_eq!(separator("# A\n"), "\n");
        assert_eq!(separator("# A"), "\n\n");
        assert_eq!(linked_page("page=12"), Some(12));
        assert_eq!(linked_page("zoom=2&page=3"), Some(3));
        assert_eq!(linked_page("page=0"), None);
        assert_eq!(linked_page("section-2"), None);
    }
}
