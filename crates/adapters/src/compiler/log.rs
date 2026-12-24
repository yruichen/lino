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
    let last_command =
        Regex::new(r"\\(?:[A-Za-z@]+|[^A-Za-z@\s])$").expect("static command expression");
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
            let mut message = captures["message"].trim().to_owned();
            // TeX stops reading right after the command it doesn't know, so the source line
            // it shows next ends with that command's name.
            if message.starts_with("Undefined control sequence") {
                if let Some(name) = lines
                    .get(index)
                    .and_then(|next| last_command.find(next.trim_end()))
                {
                    message = format!("Undefined control sequence {}", name.as_str());
                }
            }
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
                    &message,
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
            // LaTeX ends by summing up the warnings it already gave, each with its line.
            if message.starts_with("There were undefined")
                || message.starts_with("There were multiply-defined")
            {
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
            // A line of a package isn't one of the project's, so it is left out with the file.
            let file = number.and(files.current());
            let number = file.as_ref().and(number);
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
            let file = number.and(files.current());
            push(
                &mut found,
                &mut seen,
                file.clone(),
                file.and(number),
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
/// do not open a file are kept too, so their `)` closes them, not a file.
#[derive(Default)]
struct FileStack {
    open: Vec<Opened>,
}

enum Opened {
    /// A file of the project, as TeX names it: `./chapter.tex`.
    Project(String),
    /// A file of the TeX distribution, such as a package or a theme.
    System,
    /// A parenthesis in the log's text.
    Text,
}

impl FileStack {
    /// The project file TeX is reading, if it is reading one: a warning raised inside a
    /// package names a line of the package, which is no line of the project.
    fn current(&self) -> Option<String> {
        self.open.iter().rev().find_map(|opened| match opened {
            Opened::Project(name) => Some(Some(name.clone())),
            Opened::System => Some(None),
            Opened::Text => None,
        })?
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
            self.open.push(if is_file(name) {
                Opened::Project(name.to_owned())
            } else if is_system_file(name) {
                Opened::System
            } else {
                Opened::Text
            });
            rest = &after[end..];
        }
    }
}

/// A project file as TeX names it on opening: relative (`./part.tex`) with an extension.
fn is_file(name: &str) -> bool {
    name.starts_with("./") && has_extension(name)
}

/// A file TeX opens by its full path, as it does the distribution's packages:
/// `/usr/share/texlive/…/beamerthememetropolis.sty`, or `C:/texlive/…` on Windows.
fn is_system_file(name: &str) -> bool {
    let bytes = name.as_bytes();
    let absolute = name.starts_with('/')
        || (bytes.len() > 2
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'/' | b'\\'));
    absolute && has_extension(name)
}

fn has_extension(name: &str) -> bool {
    name.rsplit_once('.')
        .is_some_and(|(_, extension)| !extension.is_empty() && !extension.contains(['/', '\\']))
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
    fn a_warning_raised_inside_a_package_names_no_project_line() {
        let log = "\
(./main.tex
(/usr/share/texlive/texmf-dist/tex/latex/metropolis/beamerthememetropolis.sty
(/usr/share/texlive/texmf-dist/tex/latex/metropolis/beamerfontthememetropolis.sty
Package beamerthememetropolis Warning: Could not find Fira Sans fonts on input line 95.
))
Overfull \\vbox (4.8pt too high) detected at line 29
)
";
        let found = parse(log);
        let summary: Vec<_> = found
            .iter()
            .map(|item| (item.file.as_deref(), item.line))
            .collect();
        assert_eq!(summary, vec![(None, None), (Some("./main.tex"), Some(29))]);
    }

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
                (Some("./main.tex"), Some(20), Error, "Undefined control sequence \\undefinedcommand"),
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
