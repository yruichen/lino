use lino_application::{
    ports::StorageError,
    workspace::{Entry, Listing, Mutation, SearchMatcher, SearchOptions, WorkspacePort},
};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    time::UNIX_EPOCH,
};

pub struct FileWorkspace {
    root: PathBuf,
}
fn error(e: std::io::Error) -> StorageError {
    match e.kind() {
        std::io::ErrorKind::NotFound => StorageError::NotFound,
        std::io::ErrorKind::PermissionDenied => StorageError::Denied,
        std::io::ErrorKind::AlreadyExists => StorageError::ChangedExternally,
        _ => StorageError::Io(e.to_string()),
    }
}
fn normalize_line_endings(text: &str) -> String {
    let mut normalized = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(character) = chars.next() {
        if character == '\r' {
            if chars.clone().next() == Some('\n') {
                chars.next();
            }
            normalized.push('\n');
        } else {
            normalized.push(character);
        }
    }
    normalized
}

fn sync_directory(path: &Path) -> Result<(), StorageError> {
    #[cfg(unix)]
    {
        fs::File::open(path)
            .map_err(error)?
            .sync_all()
            .map_err(error)
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        Ok(())
    }
}

impl FileWorkspace {
    pub fn open(root: &Path) -> Result<Self, StorageError> {
        if !fs::symlink_metadata(root).map_err(error)?.is_dir() {
            return Err(StorageError::UnsupportedFile);
        }
        Ok(Self {
            root: root.canonicalize().map_err(error)?,
        })
    }
    pub fn root(&self) -> &Path {
        &self.root
    }
    pub fn resolve(&self, relative: &str, new: bool) -> Result<PathBuf, StorageError> {
        let path = Path::new(relative);
        if path.is_absolute()
            || path
                .components()
                .any(|part| !matches!(part, Component::Normal(_)))
        {
            return Err(StorageError::Denied);
        }
        let full = self.root.join(path);
        let mut current = self.root.clone();
        for part in path.components() {
            current.push(part);
            match fs::symlink_metadata(&current) {
                Ok(meta) if meta.file_type().is_symlink() => {
                    return Err(StorageError::UnsupportedFile)
                }
                Err(e) if new && current == full && e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(error(e)),
                _ => {}
            }
        }
        let full = if new && !full.try_exists().map_err(error)? {
            full.parent()
                .ok_or(StorageError::Denied)?
                .canonicalize()
                .map_err(error)?
                .join(full.file_name().ok_or(StorageError::Denied)?)
        } else {
            full.canonicalize().map_err(error)?
        };
        if !full.starts_with(&self.root) {
            return Err(StorageError::Denied);
        }
        Ok(full)
    }
    pub fn ordinary_file(&self, relative: &str) -> Result<PathBuf, StorageError> {
        let path = self.resolve(relative, false)?;
        if !fs::symlink_metadata(&path).map_err(error)?.is_file() {
            return Err(StorageError::UnsupportedFile);
        }
        Ok(path)
    }
}
impl WorkspacePort for FileWorkspace {
    fn list(&self, path: &str, hidden: bool) -> Result<Listing, StorageError> {
        let directory = self.resolve(path, false)?;
        let mut listing = Listing {
            entries: Vec::new(),
            truncated: false,
        };
        for entry in fs::read_dir(directory).map_err(error)? {
            let entry = entry.map_err(error)?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if name == ".git"
                || name == "node_modules"
                || name == "target"
                || (!hidden && name.starts_with('.'))
            {
                continue;
            }
            let meta = match fs::symlink_metadata(entry.path()) {
                Ok(meta) => meta,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(error(e)),
            };
            if meta.file_type().is_symlink() || !(meta.is_file() || meta.is_dir()) {
                continue;
            }
            if listing.entries.len() == 5000 {
                listing.truncated = true;
                break;
            }
            listing.entries.push(Entry {
                path: if path.is_empty() {
                    name.clone()
                } else {
                    format!("{path}/{name}")
                },
                name,
                directory: meta.is_dir(),
                bytes: meta.len(),
                modified: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|t| t.as_secs())
                    .unwrap_or(0),
            });
        }
        listing.entries.sort_by_cached_key(|entry| {
            (
                std::cmp::Reverse(entry.directory),
                entry.name.to_lowercase(),
                entry.name.clone(),
            )
        });
        Ok(listing)
    }
    fn read(&self, path: &str) -> Result<String, StorageError> {
        let path = self.ordinary_file(path)?;
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW);
        }
        let file = options.open(path).map_err(error)?;
        let mut bytes = Vec::new();
        file.take(4 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(error)?;
        if bytes.len() > 4 * 1024 * 1024 {
            return Err(StorageError::LimitExceeded);
        }
        if bytes.contains(&0) {
            return Err(StorageError::UnsupportedEncoding);
        }
        String::from_utf8(bytes)
            .map(|text| normalize_line_endings(text.strip_prefix('\u{feff}').unwrap_or(&text)))
            .map_err(|_| StorageError::UnsupportedEncoding)
    }
    fn fingerprint(&self, path: &str) -> Result<(u64, u32, u64), StorageError> {
        let path = self.ordinary_file(path)?;
        let metadata = fs::symlink_metadata(path).map_err(error)?;
        let modified = metadata
            .modified()
            .map_err(error)?
            .duration_since(UNIX_EPOCH)
            .map_err(|_| StorageError::Io("Invalid file timestamp".into()))?;
        Ok((modified.as_secs(), modified.subsec_nanos(), metadata.len()))
    }
    fn mutate(&self, operation: Mutation, source: &str, target: &str) -> Result<(), StorageError> {
        if target.is_empty() {
            return Err(StorageError::Denied);
        }
        let destination = self.resolve(target, true)?;
        // Destination conflicts are rejected again by the final publication.
        if destination.try_exists().map_err(error)? {
            return Err(StorageError::ChangedExternally);
        }
        match operation {
            Mutation::NewFile => {
                OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&destination)
                    .map_err(error)?
                    .sync_all()
                    .map_err(error)?;
                sync_directory(destination.parent().ok_or(StorageError::Denied)?)?;
            }
            Mutation::NewDirectory => {
                fs::create_dir(&destination).map_err(error)?;
                sync_directory(destination.parent().ok_or(StorageError::Denied)?)?;
            }
            Mutation::Copy => {
                if source.is_empty() {
                    return Err(StorageError::Denied);
                }
                let source = self.resolve(source, false)?;
                let metadata = fs::symlink_metadata(&source).map_err(error)?;
                if metadata.is_dir() {
                    if destination.starts_with(&source) {
                        return Err(StorageError::Denied);
                    }
                    let staging =
                        tempfile::tempdir_in(destination.parent().ok_or(StorageError::Denied)?)
                            .map_err(error)?;
                    copy_directory(&source, staging.path(), 0, &mut 0, &mut (128 * 1024 * 1024))?;
                    rename_noclobber(staging.path(), &destination).map_err(error)?;
                    sync_directory(destination.parent().ok_or(StorageError::Denied)?)?;
                } else {
                    copy_file(&source, &destination, 64 * 1024 * 1024)?;
                }
            }
            Mutation::Move => {
                if source.is_empty() {
                    return Err(StorageError::Denied);
                }
                let source = self.resolve(source, false)?;
                if destination.starts_with(&source) {
                    return Err(StorageError::Denied);
                }
                rename_noclobber(&source, &destination).map_err(error)?;
                sync_directory(destination.parent().ok_or(StorageError::Denied)?)?;
                if source.parent() != destination.parent() {
                    sync_directory(source.parent().ok_or(StorageError::Denied)?)?;
                }
            }
        }
        Ok(())
    }
}
fn copy_file(source: &Path, destination: &Path, remaining: u64) -> Result<u64, StorageError> {
    let meta = fs::symlink_metadata(source).map_err(error)?;
    if !meta.is_file() {
        return Err(StorageError::UnsupportedFile);
    }
    let remaining = remaining.min(64 * 1024 * 1024);
    if meta.len() > remaining {
        return Err(StorageError::LimitExceeded);
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut input = options.open(source).map_err(error)?;
    let opened = input.metadata().map_err(error)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if opened.dev() != meta.dev() || opened.ino() != meta.ino() {
            return Err(StorageError::ChangedExternally);
        }
    }
    let mut temp =
        tempfile::NamedTempFile::new_in(destination.parent().ok_or(StorageError::Denied)?)
            .map_err(error)?;
    crate::platform::preserve_metadata(&input, temp.as_file()).map_err(error)?;
    let written = std::io::copy(&mut (&mut input).take(remaining + 1), &mut temp).map_err(error)?;
    if written > remaining {
        return Err(StorageError::LimitExceeded);
    }
    let after = input.metadata().map_err(error)?;
    if after.len() != opened.len() || after.modified().ok() != opened.modified().ok() {
        return Err(StorageError::ChangedExternally);
    }
    let current = fs::symlink_metadata(source).map_err(error)?;
    if !current.file_type().is_file()
        || current.len() != after.len()
        || current.modified().ok() != after.modified().ok()
    {
        return Err(StorageError::ChangedExternally);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if current.dev() != after.dev() || current.ino() != after.ino() {
            return Err(StorageError::ChangedExternally);
        }
    }
    temp.flush().map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    temp.persist_noclobber(destination)
        .map_err(|e| error(e.error))?;
    sync_directory(destination.parent().ok_or(StorageError::Denied)?)?;
    Ok(written)
}
fn copy_directory(
    source: &Path,
    destination: &Path,
    depth: usize,
    count: &mut usize,
    remaining: &mut u64,
) -> Result<(), StorageError> {
    if depth > 64 {
        return Err(StorageError::LimitExceeded);
    }
    for entry in fs::read_dir(source).map_err(error)? {
        let entry = entry.map_err(error)?;
        *count += 1;
        if *count > 10_000 {
            return Err(StorageError::LimitExceeded);
        }
        let meta = fs::symlink_metadata(entry.path()).map_err(error)?;
        let target = destination.join(entry.file_name());
        if meta.file_type().is_symlink() {
            return Err(StorageError::UnsupportedFile);
        }
        if meta.is_dir() {
            fs::create_dir(&target).map_err(error)?;
            copy_directory(&entry.path(), &target, depth + 1, count, remaining)?;
            fs::set_permissions(&target, meta.permissions()).map_err(error)?;
        } else {
            *remaining -= copy_file(&entry.path(), &target, *remaining)?;
        }
    }
    Ok(())
}

fn rename_noclobber(source: &Path, destination: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::{ffi::CString, os::unix::ffi::OsStrExt};
        let source = CString::new(source.as_os_str().as_bytes())?;
        let destination = CString::new(destination.as_os_str().as_bytes())?;
        // Owned C strings remain alive throughout the synchronous OS call.
        #[cfg(target_os = "macos")]
        let result =
            unsafe { libc::renamex_np(source.as_ptr(), destination.as_ptr(), libc::RENAME_EXCL) };
        #[cfg(target_os = "linux")]
        let result = unsafe {
            libc::renameat2(
                libc::AT_FDCWD,
                source.as_ptr(),
                libc::AT_FDCWD,
                destination.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        return Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "Exclusive rename is unavailable",
        ));
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        return if result == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        };
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn MoveFileW(existing: *const u16, new: *const u16) -> i32;
        }
        let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
        let destination: Vec<u16> = destination
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        // MoveFileW refuses existing destinations. Buffers live through the call.
        let result = unsafe { MoveFileW(source.as_ptr(), destination.as_ptr()) };
        if result != 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }
}
pub struct Matcher(regex::Regex);
impl Matcher {
    pub fn compile(options: &SearchOptions) -> Result<Self, StorageError> {
        if options.text.is_empty() || options.text.len() > 4096 {
            return Err(StorageError::LimitExceeded);
        }
        let pattern = if options.regex {
            options.text.clone()
        } else {
            regex::escape(&options.text)
        };
        let pattern = if options.whole_word {
            format!("\\b(?:{pattern})\\b")
        } else {
            pattern
        };
        regex::RegexBuilder::new(&pattern)
            .case_insensitive(!options.case_sensitive)
            .size_limit(1024 * 1024)
            .build()
            .map(Self)
            .map_err(|e| StorageError::Io(e.to_string()))
    }
}
impl SearchMatcher for Matcher {
    fn matches(&self, text: &str) -> bool {
        self.0.is_match(text)
    }
}

pub fn trash_path(path: &Path) -> Result<(), StorageError> {
    trash::delete(path).map_err(|e| StorageError::Io(e.to_string()))
}

impl FileWorkspace {
    /// Bounded title prefix for navigation indexing, with the same granted-root rules.
    pub fn title_prefix(&self, relative: &str) -> Result<String, StorageError> {
        let path = self.ordinary_file(relative)?;
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW);
        }
        let mut bytes = Vec::new();
        options
            .open(path)
            .map_err(error)?
            .take(64 * 1024)
            .read_to_end(&mut bytes)
            .map_err(error)?;
        // A truncated final UTF-8 character does not invalidate the preceding title.
        let text = match std::str::from_utf8(&bytes) {
            Ok(text) => text,
            Err(e) if e.error_len().is_none() => std::str::from_utf8(&bytes[..e.valid_up_to()])
                .map_err(|_| StorageError::UnsupportedEncoding)?,
            Err(_) => return Err(StorageError::UnsupportedEncoding),
        };
        Ok(text.trim_start_matches('\u{feff}').to_owned())
    }
}

/// Resolve platform path identity without putting filesystem rules in native UI.
pub fn navigation_path(path: &Path) -> Result<PathBuf, StorageError> {
    let metadata = fs::symlink_metadata(path).map_err(error)?;
    if metadata.file_type().is_symlink() {
        return Err(StorageError::UnsupportedFile);
    }
    path.canonicalize().map_err(error)
}

impl FileWorkspace {
    /// Transfer an explicitly selected native source into this granted destination.
    /// Exclusive rename never overwrites; cross-volume moves fail with the source intact.
    pub fn transfer_from(
        &self,
        source: &Path,
        target: &str,
        copy: bool,
    ) -> Result<(), StorageError> {
        let source = navigation_path(source)?;
        let destination = self.resolve(target, true)?;
        if destination.starts_with(&source) {
            return Err(StorageError::Denied);
        }
        if copy {
            if fs::symlink_metadata(&source).map_err(error)?.is_dir() {
                let staging =
                    tempfile::tempdir_in(destination.parent().ok_or(StorageError::Denied)?)
                        .map_err(error)?;
                copy_directory(&source, staging.path(), 0, &mut 0, &mut (128 * 1024 * 1024))?;
                rename_noclobber(staging.path(), &destination).map_err(error)?;
                sync_directory(destination.parent().ok_or(StorageError::Denied)?)?;
            } else {
                copy_file(&source, &destination, 64 * 1024 * 1024)?;
            }
        } else {
            rename_noclobber(&source, &destination).map_err(error)?;
            sync_directory(destination.parent().ok_or(StorageError::Denied)?)?;
            if source.parent() != destination.parent() {
                sync_directory(source.parent().ok_or(StorageError::Denied)?)?;
            }
        }
        Ok(())
    }
}

impl FileWorkspace {
    /// Makes a new folder at `target` holding `files`, named by their paths inside it
    /// with `/`; a path ending in `/` is an empty folder. The folder appears whole or not
    /// at all, and never replaces anything.
    pub fn create_tree(
        &self,
        target: &str,
        files: &[(String, Vec<u8>)],
    ) -> Result<PathBuf, StorageError> {
        if target.is_empty() {
            return Err(StorageError::Denied);
        }
        let destination = self.resolve(target, true)?;
        if destination.try_exists().map_err(error)? {
            return Err(StorageError::ChangedExternally);
        }
        let parent = destination.parent().ok_or(StorageError::Denied)?;
        let staging = tempfile::tempdir_in(parent).map_err(error)?;
        for (name, bytes) in files {
            let inside = name.trim_end_matches('/');
            if inside.is_empty()
                || inside
                    .split('/')
                    .any(|part| part.is_empty() || part == "." || part == "..")
            {
                return Err(StorageError::Denied);
            }
            let path = staging.path().join(inside);
            if name.ends_with('/') {
                fs::create_dir_all(&path).map_err(error)?;
                continue;
            }
            fs::create_dir_all(path.parent().ok_or(StorageError::Denied)?).map_err(error)?;
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(error)?;
            std::io::Write::write_all(&mut file, bytes).map_err(error)?;
            file.sync_all().map_err(error)?;
        }
        rename_noclobber(staging.path(), &destination).map_err(error)?;
        // The staging folder is private; the project is an ordinary folder.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&destination, fs::Permissions::from_mode(0o755));
        }
        sync_directory(parent)?;
        Ok(destination)
    }
}
