//! The files of a new LaTeX project: a main file that reads its chapters from
//! `chapters/`, an empty `figures/` for the images dropped into the text, and `refs.bib`
//! for citations. Each template compiles as it stands, with any of the three engines.

/// What a new project is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LatexTemplate {
    /// A paper: sections, an abstract and a bibliography.
    Article,
    /// A thesis or a report: chapters, a table of contents and a bibliography.
    Thesis,
    /// Slides with beamer, a section of frames to each file.
    Slides,
}

impl LatexTemplate {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "article" => Some(Self::Article),
            "thesis" => Some(Self::Thesis),
            "slides" => Some(Self::Slides),
            _ => None,
        }
    }

    /// The project's files, by their paths inside its folder; a path ending in `/` is
    /// an empty folder. The main file comes first.
    pub fn files(self, title: &str) -> Vec<(String, String)> {
        let title = escape(title.trim());
        let mut files = match self {
            Self::Article => vec![
                ("main.tex".into(), article(&title)),
                (
                    "chapters/introduction.tex".into(),
                    "\\section{Introduction}\\label{sec:introduction}\n\nWrite here. Cite a source from refs.bib like this~\\cite{knuth1984}.\n".into(),
                ),
            ],
            Self::Thesis => vec![
                ("main.tex".into(), thesis(&title)),
                (
                    "chapters/introduction.tex".into(),
                    "\\chapter{Introduction}\\label{chap:introduction}\n\nWrite here. Cite a source from refs.bib like this~\\cite{knuth1984}.\n".into(),
                ),
                (
                    "chapters/conclusion.tex".into(),
                    "\\chapter{Conclusion}\\label{chap:conclusion}\n\n".into(),
                ),
            ],
            Self::Slides => vec![
                ("main.tex".into(), slides(&title)),
                (
                    "chapters/introduction.tex".into(),
                    "\\section{Introduction}\n\n\\begin{frame}{Introduction}\n  \\begin{itemize}\n    \\item A first point, with a source~\\cite{knuth1984}\n    \\item A second point\n  \\end{itemize}\n\\end{frame}\n".into(),
                ),
            ],
        };
        files.push(("figures/".into(), String::new()));
        files.push(("refs.bib".into(), BIBLIOGRAPHY.into()));
        files
    }
}

/// One entry, so the bibliography is never empty: BibTeX stops on a document that
/// cites nothing.
const BIBLIOGRAPHY: &str = "@book{knuth1984,\n  author    = {Knuth, Donald E.},\n  title     = {The {\\TeX}book},\n  publisher = {Addison-Wesley},\n  year      = {1984}\n}\n";

fn article(title: &str) -> String {
    format!(
        "\\documentclass[11pt]{{article}}\n\
         \\usepackage{{amsmath}}\n\
         \\usepackage{{graphicx}}\n\
         \\usepackage[hidelinks]{{hyperref}}\n\
         \n\
         \\title{{{title}}}\n\
         \\author{{}}\n\
         \\date{{\\today}}\n\
         \n\
         \\begin{{document}}\n\
         \\maketitle\n\
         \n\
         \\begin{{abstract}}\n\
         A sentence or two on what this paper shows.\n\
         \\end{{abstract}}\n\
         \n\
         \\input{{chapters/introduction}}\n\
         \n\
         \\bibliographystyle{{plain}}\n\
         \\bibliography{{refs}}\n\
         \\end{{document}}\n"
    )
}

fn thesis(title: &str) -> String {
    format!(
        "\\documentclass[11pt,oneside]{{report}}\n\
         \\usepackage{{amsmath}}\n\
         \\usepackage{{graphicx}}\n\
         \\usepackage[hidelinks]{{hyperref}}\n\
         \n\
         \\title{{{title}}}\n\
         \\author{{}}\n\
         \\date{{\\today}}\n\
         \n\
         \\begin{{document}}\n\
         \\maketitle\n\
         \\tableofcontents\n\
         \n\
         \\include{{chapters/introduction}}\n\
         \\include{{chapters/conclusion}}\n\
         \n\
         \\bibliographystyle{{plain}}\n\
         \\bibliography{{refs}}\n\
         \\end{{document}}\n"
    )
}

fn slides(title: &str) -> String {
    format!(
        "\\documentclass{{beamer}}\n\
         \\usepackage{{amsmath}}\n\
         \n\
         \\title{{{title}}}\n\
         \\author{{}}\n\
         \\date{{\\today}}\n\
         \n\
         \\begin{{document}}\n\
         \n\
         \\begin{{frame}}\n\
         \x20 \\titlepage\n\
         \\end{{frame}}\n\
         \n\
         \\input{{chapters/introduction}}\n\
         \n\
         \\begin{{frame}}[allowframebreaks]{{References}}\n\
         \x20 \\bibliographystyle{{plain}}\n\
         \x20 \\bibliography{{refs}}\n\
         \\end{{frame}}\n\
         \n\
         \\end{{document}}\n"
    )
}

/// The title as TeX typesets it: its special characters as text.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for character in text.chars() {
        match character {
            '\\' => out.push_str("\\textbackslash{}"),
            '{' | '}' | '$' | '&' | '#' | '_' | '%' => {
                out.push('\\');
                out.push(character);
            }
            '~' => out.push_str("\\textasciitilde{}"),
            '^' => out.push_str("\\textasciicircum{}"),
            '\n' | '\r' => out.push(' '),
            _ => out.push(character),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_template_has_a_main_file_chapters_figures_and_a_bibliography() {
        for template in [
            LatexTemplate::Article,
            LatexTemplate::Thesis,
            LatexTemplate::Slides,
        ] {
            let files = template.files("Notes on R&D: 50% done");
            let paths: Vec<&str> = files.iter().map(|(path, _)| path.as_str()).collect();
            assert_eq!(paths[0], "main.tex");
            assert!(paths.contains(&"chapters/introduction.tex"));
            assert!(paths.contains(&"figures/"));
            assert!(paths.contains(&"refs.bib"));
            let main = &files[0].1;
            assert!(
                main.contains("\\title{Notes on R\\&D: 50\\% done}"),
                "{main}"
            );
            assert!(main.contains("\\bibliography{refs}"));
            // Every chapter the main file reads is there, and the source it cites.
            for (path, _) in files
                .iter()
                .filter(|(path, _)| path.starts_with("chapters/"))
            {
                let name = path.trim_end_matches(".tex");
                assert!(main.contains(&format!("{{{name}}}")), "{path} is read");
            }
            assert!(files
                .iter()
                .any(|(_, text)| text.contains("\\cite{knuth1984}")));
            assert!(files[files.len() - 1].1.contains("@book{knuth1984,"));
        }
    }

    #[test]
    fn templates_parse_by_name() {
        assert_eq!(LatexTemplate::parse("thesis"), Some(LatexTemplate::Thesis));
        assert_eq!(LatexTemplate::parse("letter"), None);
    }
}
