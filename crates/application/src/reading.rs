//! Reading a PDF: where the reader was and the pages they marked. PDFs stay in the
//! user's folders and are never changed; this state lives in a small hidden file beside
//! the PDF, so it travels with the folder (decision 0021).
use std::path::{Path, PathBuf};

/// The largest PDF opened for reading; the page holds it whole while it is open.
pub const MAX_PDF_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_BOOKMARKS: usize = 2000;
pub const MAX_LABEL_CHARS: usize = 200;
pub const MAX_PAGE: u32 = 1_000_000;
pub const MAX_HIGHLIGHTS: usize = 5000;
/// A highlight covers a selection of at most this many line pieces.
pub const MAX_HIGHLIGHT_RECTS: usize = 256;
pub const MAX_HIGHLIGHT_CHARS: usize = 5000;
pub const MAX_HIGHLIGHT_ID_CHARS: usize = 32;
pub const MAX_COMMENT_CHARS: usize = 4000;
/// The side file's format; a newer one is left untouched.
pub const SCHEMA_VERSION: u32 = 1;

/// Whether this file opens for reading rather than editing.
pub fn readable_extension(extension: &str) -> bool {
    extension.eq_ignore_ascii_case("pdf")
}

/// `.paper.pdf.lino.json` beside `paper.pdf`: hidden, and named after the whole file
/// name, so `paper.pdf` and `paper.PDF` or a `paper.md` note never share one.
pub fn side_file(pdf: &Path) -> Option<PathBuf> {
    let name = pdf.file_name()?.to_str()?;
    Some(pdf.with_file_name(format!(".{name}.lino.json")))
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Position {
    /// From 1.
    pub page: u32,
    /// How far down the page the view starts, from 0 up to 1.
    pub fraction: f64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bookmark {
    /// From 1.
    pub page: u32,
    /// The reader's name for it; empty shows the page number alone.
    pub label: String,
}

/// A piece of a highlight on its page, as fractions of the page's width and height from
/// its top-left corner, so it holds at any zoom.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    fn on_page(&self) -> bool {
        let unit = |value: f64| (0.0..=1.0).contains(&value);
        unit(self.x)
            && unit(self.y)
            && self.width > 0.0
            && self.height > 0.0
            && self.x + self.width <= 1.0 + 1e-6
            && self.y + self.height <= 1.0 + 1e-6
    }
}

/// Text the reader marked on one page. The quote it made in the paper's note is the
/// reader's writing from then on; removing the highlight leaves the note as it is.
#[derive(Clone, Debug, PartialEq)]
pub struct Highlight {
    /// Chosen by the page that made it: letters, digits and `-`.
    pub id: String,
    /// From 1.
    pub page: u32,
    pub rects: Vec<Rect>,
    /// The words marked, as the PDF gives them.
    pub text: String,
    /// What the reader wrote about it; none when blank.
    pub comment: Option<String>,
}

/// Where a paper stands on the reader's list: one to read, or one read to the end.
/// A paper with neither is simply in the folder; one with a place is being read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadingStatus {
    ToRead,
    Finished,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ReadingState {
    pub position: Option<Position>,
    /// One per page, in page order.
    pub bookmarks: Vec<Bookmark>,
    /// In the order they were made.
    pub highlights: Vec<Highlight>,
    pub status: Option<ReadingStatus>,
}

impl ReadingState {
    /// The state as it is kept: bookmarks in page order with one per page (the later
    /// wins), labels trimmed to one line of bounded length.
    pub fn normalized(mut self) -> Self {
        // A comment of only spaces is no comment; its own lines are kept.
        for highlight in &mut self.highlights {
            highlight.comment = highlight
                .comment
                .take()
                .map(|comment| comment.trim().to_owned())
                .filter(|comment| !comment.is_empty());
        }
        for bookmark in &mut self.bookmarks {
            let line = bookmark
                .label
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            bookmark.label = line.chars().take(MAX_LABEL_CHARS).collect();
        }
        self.bookmarks.reverse();
        self.bookmarks.sort_by_key(|bookmark| bookmark.page);
        self.bookmarks.dedup_by_key(|bookmark| bookmark.page);
        self
    }

    pub fn validate(&self) -> Result<(), String> {
        let page = |page: u32| (1..=MAX_PAGE).contains(&page);
        if let Some(position) = self.position {
            if !page(position.page) || !(0.0..1.0).contains(&position.fraction) {
                return Err("The reading position is out of range".into());
            }
        }
        if self.bookmarks.len() > MAX_BOOKMARKS {
            return Err(format!("At most {MAX_BOOKMARKS} bookmarks are kept"));
        }
        if self.bookmarks.iter().any(|bookmark| !page(bookmark.page)) {
            return Err("A bookmark's page is out of range".into());
        }
        if self
            .bookmarks
            .windows(2)
            .any(|pair| pair[0].page >= pair[1].page)
        {
            return Err("Bookmarks must be one per page, in page order".into());
        }
        if self
            .bookmarks
            .iter()
            .any(|bookmark| bookmark.label.chars().count() > MAX_LABEL_CHARS)
        {
            return Err("A bookmark's name is too long".into());
        }
        if self.highlights.len() > MAX_HIGHLIGHTS {
            return Err(format!("At most {MAX_HIGHLIGHTS} highlights are kept"));
        }
        let mut ids = std::collections::HashSet::new();
        for highlight in &self.highlights {
            let id_ok = !highlight.id.is_empty()
                && highlight.id.len() <= MAX_HIGHLIGHT_ID_CHARS
                && highlight
                    .id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-');
            if !id_ok || !ids.insert(highlight.id.as_str()) {
                return Err("Each highlight needs a distinct name".into());
            }
            if !page(highlight.page)
                || highlight.rects.is_empty()
                || highlight.rects.len() > MAX_HIGHLIGHT_RECTS
                || !highlight.rects.iter().all(Rect::on_page)
            {
                return Err("A highlight lies outside its page".into());
            }
            if highlight.text.chars().count() > MAX_HIGHLIGHT_CHARS {
                return Err("A highlight's text is too long".into());
            }
            if highlight
                .comment
                .as_ref()
                .is_some_and(|comment| comment.chars().count() > MAX_COMMENT_CHARS)
            {
                return Err(format!(
                    "A comment is kept up to {MAX_COMMENT_CHARS} characters"
                ));
            }
        }
        Ok(())
    }

    /// Nothing worth a file: no bookmarks or highlights, and the reader at the very
    /// start. Opening a PDF and closing it again leaves its folder as it was.
    pub fn is_blank(&self) -> bool {
        self.bookmarks.is_empty()
            && self.highlights.is_empty()
            && self.status.is_none()
            && self
                .position
                .is_none_or(|position| position.page == 1 && position.fraction < 0.01)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bookmark(page: u32, label: &str) -> Bookmark {
        Bookmark {
            page,
            label: label.into(),
        }
    }

    #[test]
    fn side_file_is_hidden_beside_the_pdf_and_keeps_the_whole_name() {
        assert_eq!(
            side_file(Path::new("/papers/Smith 2020.pdf")).unwrap(),
            Path::new("/papers/.Smith 2020.pdf.lino.json")
        );
        assert_ne!(
            side_file(Path::new("/a/x.pdf")),
            side_file(Path::new("/a/x.PDF"))
        );
        assert!(readable_extension("PDF") && !readable_extension("md"));
    }

    #[test]
    fn normalizing_orders_bookmarks_keeps_the_later_per_page_and_tidies_labels() {
        let state = ReadingState {
            position: None,
            bookmarks: vec![
                bookmark(9, "end"),
                bookmark(2, "old"),
                bookmark(2, "  Method\n section "),
                bookmark(5, &"x".repeat(300)),
            ],
            highlights: vec![],
            status: None,
        }
        .normalized();
        assert_eq!(state.bookmarks[0], bookmark(2, "Method section"));
        assert_eq!(state.bookmarks[1].label.chars().count(), MAX_LABEL_CHARS);
        assert_eq!(state.bookmarks[2], bookmark(9, "end"));
        assert_eq!(state.validate(), Ok(()));
    }

    #[test]
    fn out_of_range_and_unordered_states_are_rejected() {
        let at = |page, fraction| ReadingState {
            position: Some(Position { page, fraction }),
            ..ReadingState::default()
        };
        assert!(at(0, 0.0).validate().is_err());
        assert!(at(3, 1.0).validate().is_err());
        assert!(at(3, f64::NAN).validate().is_err());
        assert!(at(3, 0.5).validate().is_ok());
        let unordered = ReadingState {
            position: None,
            bookmarks: vec![bookmark(4, ""), bookmark(4, "")],
            highlights: vec![],
            status: None,
        };
        assert!(unordered.validate().is_err());
    }

    #[test]
    fn highlights_need_distinct_names_and_rectangles_on_their_page() {
        let mark = |id: &str, rect: Rect| Highlight {
            id: id.into(),
            page: 2,
            rects: vec![rect],
            text: "words".into(),
            comment: None,
        };
        let inside = Rect {
            x: 0.1,
            y: 0.2,
            width: 0.5,
            height: 0.02,
        };
        let with = |highlights| ReadingState {
            highlights,
            ..ReadingState::default()
        };
        assert!(with(vec![mark("a1", inside), mark("b-2", inside)])
            .validate()
            .is_ok());
        assert!(with(vec![mark("a1", inside), mark("a1", inside)])
            .validate()
            .is_err());
        assert!(with(vec![mark("a 1", inside)]).validate().is_err());
        let past_edge = Rect { x: 0.8, ..inside };
        assert!(with(vec![mark("a1", past_edge)]).validate().is_err());
        assert!(!with(vec![mark("a1", inside)]).is_blank());
        let commented = |comment: &str| Highlight {
            comment: Some(comment.into()),
            ..mark("a1", inside)
        };
        assert!(with(vec![commented("Why here?")]).validate().is_ok());
        let long = "x".repeat(MAX_COMMENT_CHARS + 1);
        assert!(with(vec![commented(&long)]).validate().is_err());
        let kept = with(vec![commented("  two\nlines  "), commented("   ")]).normalized();
        assert_eq!(kept.highlights[0].comment.as_deref(), Some("two\nlines"));
        assert_eq!(kept.highlights[1].comment, None);
    }

    #[test]
    fn only_a_reader_at_the_start_with_no_bookmarks_is_blank() {
        assert!(ReadingState::default().is_blank());
        let start = ReadingState {
            position: Some(Position {
                page: 1,
                fraction: 0.0,
            }),
            bookmarks: vec![],
            highlights: vec![],
            status: None,
        };
        assert!(start.is_blank());
        let further = ReadingState {
            position: Some(Position {
                page: 2,
                fraction: 0.0,
            }),
            ..start.clone()
        };
        assert!(!further.is_blank());
        let marked = ReadingState {
            bookmarks: vec![bookmark(1, "")],
            ..start.clone()
        };
        assert!(!marked.is_blank());
        // A paper put on the list is kept even before it is opened.
        let listed = ReadingState {
            status: Some(ReadingStatus::ToRead),
            ..start
        };
        assert!(!listed.is_blank());
    }
}
