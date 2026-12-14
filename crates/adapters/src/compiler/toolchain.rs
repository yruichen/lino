//! Finds the TeX distribution. An app opened from Finder, the Dock or the Start menu does
//! not inherit a terminal's PATH, so besides PATH the folders the common distributions
//! install into are searched: MacTeX, TeX Live, TinyTeX, Homebrew and MiKTeX.
use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
    process::Command,
};

fn program(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}

/// `name`, such as `latexmk` or `context`, from the found distribution, with its folder
/// first on PATH so it finds the engines and tools installed beside it. Looked up on each
/// use, so a distribution installed while Lino runs is found on the next compile.
pub fn tool(name: &str) -> Option<Command> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    command_in(name, &find(name, &path)?, &path)
}

fn command_in(name: &str, folder: &Path, path: &OsStr) -> Option<Command> {
    let mut command = Command::new(folder.join(program(name)));
    let folders = std::iter::once(folder.to_path_buf()).chain(std::env::split_paths(path));
    command.env("PATH", std::env::join_paths(folders).ok()?);
    Some(command)
}

/// The first folder holding `name`: PATH, then where distributions install.
fn find(name: &str, path: &OsStr) -> Option<PathBuf> {
    let program = program(name);
    std::env::split_paths(path)
        .chain(install_folders())
        .find(|folder| folder.join(&program).is_file())
}

fn install_folders() -> Vec<PathBuf> {
    let variable = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let mut folders = vec![];
    if cfg!(target_os = "macos") {
        folders.extend(
            [
                "/Library/TeX/texbin",
                "/usr/texbin",
                "/opt/homebrew/bin",
                "/usr/local/bin",
            ]
            .map(PathBuf::from),
        );
        folders.extend(texlive_bins(Path::new("/usr/local/texlive")));
        folders.extend(
            variable("HOME")
                .iter()
                .flat_map(|home| platform_bins(&home.join("Library/TinyTeX/bin"))),
        );
    } else if cfg!(windows) {
        folders.extend(
            variable("LOCALAPPDATA").map(|dir| dir.join(r"Programs\MiKTeX\miktex\bin\x64")),
        );
        folders.extend(variable("ProgramFiles").map(|dir| dir.join(r"MiKTeX\miktex\bin\x64")));
        folders.extend(texlive_bins(Path::new(r"C:\texlive")));
        folders.extend(
            variable("APPDATA")
                .iter()
                .flat_map(|dir| platform_bins(&dir.join(r"TinyTeX\bin"))),
        );
    } else {
        folders.extend(["/usr/bin", "/usr/local/bin"].map(PathBuf::from));
        folders.extend(texlive_bins(Path::new("/usr/local/texlive")));
        folders.extend(
            variable("HOME")
                .iter()
                .flat_map(|home| platform_bins(&home.join(".TinyTeX/bin"))),
        );
    }
    folders
}

/// `<root>/<year>/bin/<platform>`, newest year first.
fn texlive_bins(root: &Path) -> Vec<PathBuf> {
    let mut years: Vec<PathBuf> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    name.len() == 4 && name.bytes().all(|byte| byte.is_ascii_digit())
                })
        })
        .collect();
    years.sort_by(|a, b| b.cmp(a));
    years
        .iter()
        .flat_map(|year| platform_bins(&year.join("bin")))
        .collect()
}

/// Each platform folder under a distribution's `bin`, such as `universal-darwin`.
fn platform_bins(bin: &Path) -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = std::fs::read_dir(bin)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    folders.sort();
    folders
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn texlive_years_are_searched_newest_first() {
        let root = tempfile::tempdir().unwrap();
        for year in ["2023", "2025", "notes"] {
            std::fs::create_dir_all(root.path().join(year).join("bin/universal-darwin")).unwrap();
        }
        assert_eq!(
            texlive_bins(root.path()),
            vec![
                root.path().join("2025/bin/universal-darwin"),
                root.path().join("2023/bin/universal-darwin"),
            ]
        );
    }

    #[test]
    fn latexmk_on_path_is_found_and_its_folder_leads_the_child_path() {
        let empty = tempfile::tempdir().unwrap();
        let tex = tempfile::tempdir().unwrap();
        std::fs::write(tex.path().join(program("latexmk")), "").unwrap();
        let path = std::env::join_paths([empty.path(), tex.path()]).unwrap();
        assert_eq!(find("latexmk", &path).as_deref(), Some(tex.path()));
        let command = command_in("latexmk", tex.path(), &path).unwrap();
        assert_eq!(
            command.get_program(),
            tex.path().join(program("latexmk")).as_os_str()
        );
        let child_path = command
            .get_envs()
            .find(|(key, _)| *key == "PATH")
            .and_then(|(_, value)| value)
            .unwrap();
        let first = std::env::split_paths(child_path).next().unwrap();
        assert_eq!(first, tex.path());
    }
}
