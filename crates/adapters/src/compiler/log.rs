//! Diagnostics from a TeX log written with `-file-line-error` and unwrapped lines
//! (`max_print_line`). Errors name their file and line; warnings name an input line in
//! whichever file TeX had open, which the log shows as nested `(file … )` groups.
use lino_application::compile::{CompileDiagnostic, CompileDiagnosticSeverity};
use regex::Regex;
use std::collections::HashSet;

const MAX_DIAGNOSTICS: usize = 500;

pub(super) fn parse(log: &str) -> Vec<CompileDiagnostic> {
    let error = Regex::new(r"^(?P<file>[^:\n]+\.[A-Za-z]+):(?P<line>[0-9]+):\s*(?P<message>.*)$")
        .expect("static error expression");
    let warning = Regex::new(
        r"^(?:LaTeX|(?:Package|Class) (?P<package>[\w.-]+)|LaTeX (?P<kind>\w+)) Warning: (?P<message>.*)$",
    )
    .expect("static warning expression");
    // ConTeXt: `tex error       > tex error on line 2 in file /…/main.tex: Undefined …`.
    let context_error = Regex::new(
        r"^tex error\s*> tex error on line (?P<line>[0-9]+) in file (?P<file>.+?): (?P<message>.*)$",
    )
    .expect("static ConTeXt error expression");
    let input_line =
        Regex::new(r"(?:on|at) input line (?P<line>[0-9]+)").expect("static line expression");
    let box_lines =
        Regex::new(r"^(?P<kind>Overfull|Underfull) \\[hv]box .*?(?:at lines? (?P<line>[0-9]+)|$)")
            .expect("static box expression");

    let mut files = FileStack::default();
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let lines: Vec<&str> = log.lines().collect();
    let mut index = 0;
    while index < lines.len() && found.len() < MAX_DIAGNOSTICS {
        let line = lines[index];
        index += 1;
        if let Some(captures) = error.captures(line) {
            let message = captures["message"].trim();
            // The stop that follows an error repeats it without saying more.
            if !message.is_empty()
                && !message.starts_with("Emergency stop")
                && !message.starts_with("==> Fatal error occurred")
            {
                push(
                    &mut found,
                    &mut seen,
                    Some(captures["file"].to_owned()),
                    captures["line"].parse().ok(),
                    CompileDiagnosticSeverity::Error,
                    message,
                );
            }
            continue;
        }
        if let Some(captures) = context_error.captures(line) {
            push(
                &mut found,
                &mut seen,
                Some(captures["file"].to_owned()),
                captures["line"].parse().ok(),
                CompileDiagnosticSeverity::Error,
                captures["message"].trim(),
            );
            continue;
        }
        if let Some(captures) = warning.captures(line) {
            // A warning continues on following lines, indented or marked with its package.
            let mut message = captures["message"].trim().to_owned();
            let continuation = captures
                .name("package")
                .or_else(|| captures.name("kind"))
                .map(|name| format!("({})", name.as_str()));
            while let Some(next) = lines.get(index) {
                let next = next.trim_end();
                let more = match &continuation {
                    Some(prefix) => next.trim_start().strip_prefix(prefix.as_str()),
                    None => (!next.is_empty() && next.starts_with(' ')).then_some(next),
                };
                let Some(more) = more else { break };
                message.push(' ');
                message.push_str(more.trim());
                index += 1;
            }
            // latexmk reruns until references settle; a rerun hint left in the last log says nothing new.
            if message.contains("Rerun to get") || message.contains("Label(s) may have changed") {
                continue;
            }
            let severity = if captures
                .name("kind")
                .is_some_and(|kind| kind.as_str() == "Font")
            {
                CompileDiagnosticSeverity::Info
            } else {
                CompileDiagnosticSeverity::Warning
            };
            let number = input_line
                .captures(&message)
                .and_then(|captures| captures["line"].parse().ok());
            let file = number.and(files.current());
            push(
                &mut found,
                &mut seen,
                file,
                number,
                severity,
                message.trim_end_matches('.'),
            );
            continue;
        }
        if let Some(captures) = box_lines.captures(line) {
            let severity = if &captures["kind"] == "Overfull" {
                CompileDiagnosticSeverity::Warning
            } else {
                CompileDiagnosticSeverity::Info
            };
            let number = captures
                .name("line")
                .and_then(|line| line.as_str().parse().ok());
            let message = line.split(" in paragraph").next().unwrap_or(line).trim();
            push(
                &mut found,
                &mut seen,
                number.and(files.current()),
                number,
                severity,
                message,
            );
        }
        files.scan(line);
    }
    found
}

fn push(
    found: &mut Vec<CompileDiagnostic>,
    seen: &mut HashSet<(Option<String>, Option<u32>, String)>,
    file: Option<String>,
    line: Option<u32>,
    severity: CompileDiagnosticSeverity,
    message: &str,
) {
    if seen.insert((file.clone(), line, message.to_owned())) {
        found.push(CompileDiagnostic {
            file,
            line,
            column: None,
            severity,
            message: message.to_owned(),
        });
    }
}

/// The files TeX has open, from the log's `(./chapter.tex … )` groups. Parentheses that
/// do not open a file are kept as unnamed entries, so their `)` closes them, not a file.
#[derive(Default)]
struct FileStack {
    open: Vec<Option<String>>,
}

impl FileStack {
    fn current(&self) -> Option<String> {
        self.open.iter().rev().flatten().next().cloned()
    }

    fn scan(&mut self, line: &str) {
        let mut rest = line;
        while let Some(at) = rest.find(['(', ')']) {
            if rest.as_bytes()[at] == b')' {
                self.open.pop();
                rest = &rest[at + 1..];
                continue;
            }
            let after = &rest[at + 1..];
            let end = after
                .find(|c: char| c.is_whitespace() || c == '(' || c == ')')
                .unwrap_or(after.len());
            let name = &after[..end];
            self.open.push(is_file(name).then(|| name.to_owned()));
            rest = &after[end..];
        }
    }
}

/// A project file as TeX names it on opening: relative (`./part.tex`) with an extension.
/// System files open by absolute path; they are pushed as unnamed so warnings raised
/// inside them are not pinned on a project line.
fn is_file(name: &str) -> bool {
    name.starts_with("./")
        && name
            .rsplit_once('.')
            .is_some_and(|(_, extension)| !extension.contains('/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOG: &str = "\
This is XeTeX, Version 3.141592653
(./main.tex
LaTeX2e <2025-11-01>
(/usr/local/texlive/2026/texmf-dist/tex/latex/base/article.cls
Document Class: article 2024/06/29 v1.4n Standard LaTeX document class
(/usr/local/texlive/2026/texmf-dist/tex/latex/base/size10.clo))
(./chapter.tex
LaTeX Warning: Reference `fig:missing' on page 1 undefined on input line 4.
Overfull \\hbox (12.5pt too wide) in paragraph at lines 7--9
[]\\TU/lmr/m/n/10 Some long words
)
Package hyperref Warning: Token not allowed in a PDF string (Unicode):
(hyperref)                removing `math shift' on input line 12.
LaTeX Font Warning: Font shape `TU/lmr/m/sl' undefined
(Font)              using `TU/lmr/m/n' instead on input line 14.
./main.tex:20: Undefined control sequence.
l.20 \\undefinedcommand
./main.tex:20: Emergency stop.
LaTeX Warning: There were undefined references.
LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.
)
";

    #[test]
    fn errors_and_warnings_are_placed_in_their_own_files() {
        let found = parse(LOG);
        let summary: Vec<_> = found
            .iter()
            .map(|item| {
                (
                    item.file.as_deref(),
                    item.line,
                    item.severity,
                    item.message.as_str(),
                )
            })
            .collect();
        use CompileDiagnosticSeverity::*;
        assert_eq!(
            summary,
            vec![
                (Some("./chapter.tex"), Some(4), Warning, "Reference `fig:missing' on page 1 undefined on input line 4"),
                (Some("./chapter.tex"), Some(7), Warning, "Overfull \\hbox (12.5pt too wide)"),
                (
                    Some("./main.tex"),
                    Some(12),
                    Warning,
                    "Token not allowed in a PDF string (Unicode): removing `math shift' on input line 12"
                ),
                (
                    Some("./main.tex"),
                    Some(14),
                    Info,
                    "Font shape `TU/lmr/m/sl' undefined using `TU/lmr/m/n' instead on input line 14"
                ),
                (Some("./main.tex"), Some(20), Error, "Undefined control sequence."),
                (None, None, Warning, "There were undefined references"),
            ]
        );
    }

    #[test]
    fn a_context_error_names_its_file_and_line() {
        let log = "fonts           > 'fallback modern rm 12pt' is loaded\ntex error       > tex error on line 2 in file /build/main.tex: Undefined control sequence\n";
        let found = parse(log);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].file.as_deref(), Some("/build/main.tex"));
        assert_eq!(found[0].line, Some(2));
        assert_eq!(found[0].severity, CompileDiagnosticSeverity::Error);
        assert_eq!(found[0].message, "Undefined control sequence");
    }
}
