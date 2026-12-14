//! Reads an uncompressed SyncTeX file (`-synctex=-1`) into the application's index.
//! Only the project's own files are kept: inputs under the build's source folder,
//! named relative to it. Records use TeX's scaled points from a one-inch origin,
//! which the header's offsets move to the page's corner.
use lino_application::compile::{SyncIndex, SyncLine, SyncPoint};
use std::collections::HashMap;

pub(super) fn parse(text: &str, source_folder: &str) -> SyncIndex {
    let prefix = format!("{}/", source_folder.trim_end_matches('/'));
    let mut index = SyncIndex::default();
    // Input tags to project file numbers; a system file maps to none.
    let mut files: HashMap<u32, Option<u32>> = HashMap::new();
    let (mut unit, mut x_offset, mut y_offset, mut magnification) = (1i64, 0i64, 0i64, 1000i64);
    let mut page = 0u32;
    // For each open box, the typeset line its contents belong to.
    let mut open: Vec<Option<u32>> = Vec::new();
    let scale = |value: i64, unit: i64, magnification: i64| value * unit * magnification / 1000;
    for line in text.lines() {
        let Some(kind) = line.chars().next() else {
            continue;
        };
        let body = &line[kind.len_utf8()..];
        match kind {
            'I' => {
                let Some((tag, path)) = line
                    .strip_prefix("Input:")
                    .and_then(|rest| rest.split_once(':'))
                else {
                    continue;
                };
                let Ok(tag) = tag.parse() else { continue };
                let relative = path.strip_prefix(&prefix).map(normalize);
                let number = relative.map(|relative| {
                    index
                        .files
                        .iter()
                        .position(|name| *name == relative)
                        .unwrap_or_else(|| {
                            index.files.push(relative);
                            index.files.len() - 1
                        }) as u32
                });
                files.insert(tag, number);
            }
            'U' | 'X' | 'Y' | 'M' => {
                let Some((name, value)) = line.split_once(':') else {
                    continue;
                };
                let Ok(value) = value.trim().parse::<i64>() else {
                    continue;
                };
                match name {
                    "Unit" => unit = value.max(1),
                    "X Offset" => x_offset = value,
                    "Y Offset" => y_offset = value,
                    "Magnification" => magnification = if value > 0 { value } else { 1000 },
                    _ => {}
                }
            }
            '{' => {
                page = body.parse().unwrap_or(page);
                open.clear();
            }
            '}' => open.clear(),
            '[' => {
                let parent = open.last().copied().flatten();
                open.push(parent);
            }
            ']' | ')' => {
                open.pop();
            }
            '(' => {
                let parent = open.last().copied().flatten();
                let Some(record) = Record::parse(body) else {
                    open.push(parent);
                    continue;
                };
                let file = files.get(&record.tag).copied().flatten();
                let (width, height) = (record.width, record.height + record.depth);
                // Empty boxes and boxes from system files hold their contents for the line around them.
                let Some(file) = file.filter(|_| width > 0 && height > 0) else {
                    open.push(parent);
                    continue;
                };
                index.lines.push(SyncLine {
                    page,
                    left: scale(record.h, unit, magnification) + x_offset,
                    top: scale(record.v - record.height, unit, magnification) + y_offset,
                    width: scale(width, unit, magnification),
                    height: scale(height, unit, magnification),
                    file,
                    line: record.line,
                });
                open.push(Some(index.lines.len() as u32 - 1));
            }
            // A box written whole, with nothing inside: ConTeXt writes each typeset line this
            // way, and LaTeX an image or a rule.
            'h' => {
                let Some(record) = Record::parse(body) else {
                    continue;
                };
                let (width, height) = (record.width, record.height + record.depth);
                let Some(file) = files
                    .get(&record.tag)
                    .copied()
                    .flatten()
                    .filter(|_| width > 0 && height > 0)
                else {
                    continue;
                };
                index.lines.push(SyncLine {
                    page,
                    left: scale(record.h, unit, magnification) + x_offset,
                    top: scale(record.v - record.height, unit, magnification) + y_offset,
                    width: scale(width, unit, magnification),
                    height: scale(height, unit, magnification),
                    file,
                    line: record.line,
                });
            }
            'x' | 'k' | 'g' | '$' => {
                let (Some(within), Some(record)) =
                    (open.last().copied().flatten(), Record::parse(body))
                else {
                    continue;
                };
                if let Some(file) = files.get(&record.tag).copied().flatten() {
                    index.points.push(SyncPoint {
                        within,
                        x: scale(record.h, unit, magnification) + x_offset,
                        file,
                        line: record.line,
                    });
                }
            }
            _ => {}
        }
    }
    index
}

/// `./chapters/./one.tex` as `chapters/one.tex`.
fn normalize(path: &str) -> String {
    path.split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect::<Vec<_>>()
        .join("/")
}

/// `tag,line:h,v[:width[,height,depth]]`.
struct Record {
    tag: u32,
    line: u32,
    h: i64,
    v: i64,
    width: i64,
    height: i64,
    depth: i64,
}

impl Record {
    fn parse(body: &str) -> Option<Self> {
        let mut parts = body.split(':');
        let (tag, line) = parts.next()?.split_once(',')?;
        let (h, v) = parts.next()?.split_once(',')?;
        let mut size = parts
            .next()
            .unwrap_or_default()
            .split(',')
            .map(|value| value.parse().unwrap_or(0));
        Some(Self {
            tag: tag.parse().ok()?,
            line: line.parse().ok()?,
            h: h.parse().ok()?,
            v: v.parse().ok()?,
            width: size.next().unwrap_or(0),
            height: size.next().unwrap_or(0),
            depth: size.next().unwrap_or(0),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Abridged from XeTeX's output for a paragraph on lines 3–4 of main.tex.
    const SYNCTEX: &str = "\
SyncTeX Version:1
Input:1:/build/src/./main.tex
Input:2:/usr/local/texlive/2026/texmf-dist/tex/latex/base/article.cls
Output:xdv
Magnification:1000
Unit:1
X Offset:4736287
Y Offset:4736287
Content:
!120
{1
[1,4:0,0:30000000,40000000,0
(2,4:0,0:0,0,0
)
(1,4:0,1000000:30000000,500000,150000
g1,3:2000000,1000000
x1,3:5000000,1000000
g1,4:20000000,1000000
)
]
}1
Input:3:/build/src/chapters/./one.tex
{2
[3,1:0,0:30000000,40000000,0
(3,2:0,2000000:30000000,500000,150000
x3,2:100,2000000
)
]
}2
Postamble:
Count:12
";

    #[test]
    fn project_lines_and_their_words_are_kept_with_page_corner_positions() {
        let index = parse(SYNCTEX, "/build/src");
        assert_eq!(index.files, vec!["main.tex", "chapters/one.tex"]);
        assert_eq!(index.lines.len(), 2);
        let first = index.lines[0];
        assert_eq!((first.page, first.line, first.file), (1, 4, 0));
        assert_eq!(first.left, 4_736_287);
        assert_eq!(first.top, 1_000_000 - 500_000 + 4_736_287);
        assert_eq!(first.height, 650_000);
        assert_eq!(
            index
                .points
                .iter()
                .filter(|point| point.within == 0)
                .count(),
            3
        );
        assert_eq!(index.lines[1].page, 2);
        // A word in the paragraph keeps its own line, though the box was finished on line 4.
        let y = (first.top as f64 + 100_000.0) / (65536.0 * 72.27 / 72.0);
        let x = (2_000_000.0 + 4_736_287.0) / (65536.0 * 72.27 / 72.0);
        assert_eq!(index.source_at(1, x, y), Some(("main.tex", 3)));
        assert_eq!(index.pdf_at("chapters/one.tex", 2)[0].page, 2);
    }

    #[test]
    fn context_lines_written_as_whole_boxes_are_kept() {
        let text = "SyncTeX Version:1\nInput:1:/build/src/main.tex\nOutput:pdf\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n!115\n{1\n[0,0:0,0:0,0,0\nv0,0:0,55380990:39158276,55380990,0\nh1,7:4661756,10915261:14815829,655360,327680\nh1,7:20078178,10915261:0,655360,327680\n]\n}1\n";
        let index = parse(text, "/build/src");
        assert_eq!(index.lines.len(), 1);
        assert_eq!((index.lines[0].page, index.lines[0].line), (1, 7));
        assert_eq!(index.pdf_at("main.tex", 7)[0].page, 1);
    }
}
