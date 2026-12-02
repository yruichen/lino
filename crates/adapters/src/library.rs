//! My Library's file on disk: creating a new one without touching an existing file, and
//! recognising a `.bib` that a reference manager keeps rewriting.
use lino_application::library::{keeper_from_header, LibraryKeeper, HEADER_BYTES};
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};

/// Better BibTeX's records are read only up to this size; a larger file is not its.
const RECORDS_LIMIT: u64 = 256 << 20;
const CHUNK: usize = 1 << 20;

/// Creates an empty library at `path`, with its folder. A file already there is kept as
/// it is and becomes the library.
pub fn create(path: &Path) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
    {
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists && path.is_file() => Ok(()),
        Err(error) => Err(error),
    }
}

/// The reference manager that rewrites this file, if one is known to: a header it writes,
/// or Zotero's Better BibTeX listing the file among its automatic exports.
pub fn keeper(path: &Path) -> Option<LibraryKeeper> {
    let mut head = Vec::with_capacity(HEADER_BYTES);
    fs::File::open(path)
        .ok()?
        .take(HEADER_BYTES as u64)
        .read_to_end(&mut head)
        .ok()?;
    keeper_from_header(&String::from_utf8_lossy(&head)).or_else(|| {
        zotero_data_folders()
            .iter()
            .any(|folder| zotero_exports(folder, path))
            .then_some(LibraryKeeper::Zotero)
    })
}

/// Whether Better BibTeX's records in a Zotero data folder name this file. Its database
/// layout changes between versions, so the records are searched for the path itself
/// rather than read as tables.
fn zotero_exports(folder: &Path, path: &Path) -> bool {
    let Ok(entries) = fs::read_dir(folder) else {
        return false;
    };
    let mut spellings = vec![path.to_path_buf()];
    spellings.extend(fs::canonicalize(path).ok());
    let mut needles: Vec<String> = Vec::new();
    for spelling in spellings {
        let text = spelling.to_string_lossy().into_owned();
        // JSON records write a Windows path's backslashes twice.
        for needle in [text.replace('\\', "\\\\"), text] {
            if !needles.contains(&needle) {
                needles.push(needle);
            }
        }
    }
    let pattern = needles
        .iter()
        .map(|needle| regex::escape(needle))
        .collect::<Vec<_>>()
        .join("|");
    let Ok(pattern) = regex::bytes::Regex::new(&pattern) else {
        return false;
    };
    let overlap = needles.iter().map(String::len).max().unwrap_or(0);
    entries.flatten().any(|entry| {
        entry
            .file_name()
            .to_string_lossy()
            .starts_with("better-bibtex")
            && entry
                .metadata()
                .is_ok_and(|meta| meta.is_file() && meta.len() <= RECORDS_LIMIT)
            && contains(&entry.path(), &pattern, overlap).unwrap_or(false)
    })
}

/// Searches a file in chunks that overlap by the longest needle, so a match across a
/// chunk boundary is still found.
fn contains(path: &Path, pattern: &regex::bytes::Regex, overlap: usize) -> io::Result<bool> {
    let mut file = fs::File::open(path)?;
    let mut window = Vec::with_capacity(CHUNK + overlap);
    let mut chunk = vec![0; CHUNK];
    loop {
        let read = file.read(&mut chunk)?;
        if read == 0 {
            return Ok(false);
        }
        window.extend_from_slice(&chunk[..read]);
        if pattern.is_match(&window) {
            return Ok(true);
        }
        let keep = window.len().min(overlap);
        window.drain(..window.len() - keep);
    }
}

/// Zotero's data folders: the default `~/Zotero`, and one a profile moved it to.
fn zotero_data_folders() -> Vec<PathBuf> {
    let variable = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let home = variable(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
    let mut folders: Vec<PathBuf> = home.iter().map(|home| home.join("Zotero")).collect();
    let profiles = if cfg!(target_os = "macos") {
        home.map(|home| home.join("Library/Application Support/Zotero/Profiles"))
    } else if cfg!(windows) {
        variable("APPDATA").map(|folder| folder.join(r"Zotero\Zotero\Profiles"))
    } else {
        home.map(|home| home.join(".zotero/zotero"))
    };
    let profiles = profiles
        .and_then(|folder| fs::read_dir(folder).ok())
        .into_iter()
        .flatten()
        .flatten();
    for profile in profiles {
        let Ok(prefs) = fs::read_to_string(profile.path().join("prefs.js")) else {
            continue;
        };
        if let Some(folder) = data_folder_pref(&prefs).map(PathBuf::from) {
            if !folders.contains(&folder) {
                folders.push(folder);
            }
        }
    }
    folders
}

/// The data folder a Zotero `prefs.js` names, when it names one.
fn data_folder_pref(prefs: &str) -> Option<String> {
    let line = prefs
        .lines()
        .find(|line| line.contains(r#"user_pref("extensions.zotero.dataDir","#))?;
    let value = line
        .split_once(r#"dataDir", ""#)?
        .1
        .rsplit_once(r#"");"#)?
        .0;
    Some(value.replace(r#"\""#, "\"").replace(r"\\", r"\"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creating_makes_the_folder_and_keeps_an_existing_library() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("Lino/library.bib");
        create(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"");
        fs::write(&path, "@book{kept, title={Kept}}\n").unwrap();
        create(&path).unwrap();
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "@book{kept, title={Kept}}\n"
        );
        assert!(create(folder.path()).is_err());
    }

    #[test]
    fn better_bibtex_records_naming_the_file_mark_it_as_zotero_kept() {
        let zotero = tempfile::tempdir().unwrap();
        let library = tempfile::tempdir().unwrap();
        let exported = library.path().join("exported.bib");
        let other = library.path().join("other.bib");
        fs::write(&exported, "@book{a, title={A}}").unwrap();
        fs::write(&other, "@book{b, title={B}}").unwrap();
        // The path sits across the first chunk boundary of a database larger than a chunk.
        let path = fs::canonicalize(&exported).unwrap();
        let text = path.to_string_lossy();
        let mut records = vec![0u8; CHUNK - text.len() / 2];
        records.extend_from_slice(format!(r#"{{"path":"{text}"}}"#).as_bytes());
        records.extend(vec![0u8; 4096]);
        fs::write(zotero.path().join("better-bibtex.sqlite"), &records).unwrap();
        fs::write(
            zotero.path().join("zotero.sqlite"),
            other.to_string_lossy().as_bytes(),
        )
        .unwrap();
        assert!(zotero_exports(zotero.path(), &exported));
        assert!(!zotero_exports(zotero.path(), &other));
    }

    #[test]
    fn a_profile_names_a_moved_data_folder() {
        let prefs = "user_pref(\"extensions.zotero.useDataDir\", true);\nuser_pref(\"extensions.zotero.dataDir\", \"C:\\\\Users\\\\me\\\\Zotero Data\");\n";
        assert_eq!(
            data_folder_pref(prefs).as_deref(),
            Some(r"C:\Users\me\Zotero Data")
        );
        assert_eq!(data_folder_pref("user_pref(\"other\", 1);"), None);
    }

    #[test]
    fn a_mendeley_header_is_found_in_the_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("mendeley.bib");
        fs::write(
            &path,
            "Automatically generated by Mendeley Desktop.\nAny changes to this file will be lost if it is regenerated by Mendeley.\n",
        )
        .unwrap();
        assert_eq!(keeper(&path), Some(LibraryKeeper::Mendeley));
    }
}
