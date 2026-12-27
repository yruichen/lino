//! Names a document refers to: `\label` keys from the build's `.aux` files, which cover
//! every included file, and entry keys from the project's `.bib` files. Both reads are
//! bounded, since they serve completion only.
use lino_application::compile::ProjectSymbols;
use regex::Regex;
use std::{collections::BTreeSet, fs, io::Read, path::Path};

const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_FILES: usize = 64;
const MAX_KEYS: usize = 10_000;

pub(super) fn collect(build: &Path, bibliographies: &[std::path::PathBuf]) -> ProjectSymbols {
    // `\newlabel{key}{{number}{page}…}`: the number is the first group.
    let label =
        Regex::new(r"\\newlabel\{([^{}]+)\}(?:\{\{([^{}]*)\})?").expect("static label expression");
    let entry =
        Regex::new(r"@\s*([A-Za-z]+)\s*[{(]\s*([^,\s{}()]+)\s*,").expect("static entry expression");
    let mut labels = BTreeSet::new();
    let mut numbers = std::collections::BTreeMap::new();
    let mut auxiliary = Vec::new();
    find_aux(build, &mut auxiliary, 0);
    for path in auxiliary.iter().take(MAX_FILES) {
        for captures in label.captures_iter(&read(path)) {
            let key = &captures[1];
            // cleveref and hyperref add shadow labels beside each real one.
            if !key.ends_with("@cref") && !key.starts_with("tocindent") && labels.len() < MAX_KEYS {
                labels.insert(key.to_owned());
                // A number written with commands, as some classes do, isn't shown.
                if let Some(number) = captures.get(2).map(|number| number.as_str().trim()) {
                    if !number.is_empty() && !number.contains('\\') {
                        numbers.insert(key.to_owned(), number.to_owned());
                    }
                }
            }
        }
    }
    let mut citations = BTreeSet::new();
    for path in bibliographies.iter().take(MAX_FILES) {
        for captures in entry.captures_iter(&read(path)) {
            let kind = captures[1].to_ascii_lowercase();
            if !["string", "comment", "preamble"].contains(&kind.as_str())
                && citations.len() < MAX_KEYS
            {
                citations.insert(captures[2].to_owned());
            }
        }
    }
    ProjectSymbols {
        labels: labels.into_iter().collect(),
        citations: citations.into_iter().collect(),
        numbers: numbers.into_iter().collect(),
    }
}

fn find_aux(folder: &Path, found: &mut Vec<std::path::PathBuf>, depth: usize) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() && depth < 4 {
            find_aux(&path, found, depth + 1);
        } else if kind.is_file() && path.extension().is_some_and(|extension| extension == "aux") {
            found.push(path);
        }
    }
}

fn read(path: &Path) -> String {
    let mut text = String::new();
    if let Ok(file) = fs::File::open(path) {
        let mut bytes = Vec::new();
        let _ = file.take(MAX_FILE_BYTES).read_to_end(&mut bytes);
        text = String::from_utf8_lossy(&bytes).into_owned();
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_and_citation_keys_are_found_without_their_shadows() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(
            folder.path().join("main.aux"),
            "\\newlabel{sec:intro}{{1}{1}}\n\\newlabel{sec:intro@cref}{{[section][1][]1}{1}}\n",
        )
        .unwrap();
        fs::create_dir(folder.path().join("chapters")).unwrap();
        fs::write(
            folder.path().join("chapters/one.aux"),
            "\\newlabel{eq:one}{{1}{2}}\n\\newlabel{tab:x}{{\\relax 2}{3}}\n",
        )
        .unwrap();
        let bib = folder.path().join("refs.bib");
        fs::write(
            &bib,
            "@string{acm = \"ACM\"}\n@Book{knuth1984,\n  title = {The TeXbook}}\n@article( lamport94 , title={x})\n",
        )
        .unwrap();
        let symbols = collect(folder.path(), &[bib]);
        assert_eq!(symbols.labels, vec!["eq:one", "sec:intro", "tab:x"]);
        assert_eq!(
            symbols.numbers,
            vec![
                ("eq:one".to_owned(), "1".to_owned()),
                ("sec:intro".to_owned(), "1".to_owned())
            ]
        );
        assert_eq!(symbols.citations, vec!["knuth1984", "lamport94"]);
    }
}
