use std::{fs::File, io, path::Path};

/// A temporary file beside a document the writer will see, to be renamed into place.
/// `tempfile` makes its files readable by their owner alone, which suits scratch files
/// but not a saved note, an export or a pasted image: those get the mode any new file of
/// the writer's gets (0666 less their umask), so a web page or a picture stays readable
/// to a web server, a shared folder or another account, as one saved by any other app.
pub(crate) fn new_file_in(directory: &Path) -> io::Result<tempfile::NamedTempFile> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tempfile::Builder::new()
            .permissions(std::fs::Permissions::from_mode(0o666))
            .tempfile_in(directory)
    }
    #[cfg(not(unix))]
    {
        tempfile::Builder::new().tempfile_in(directory)
    }
}

pub(crate) fn preserve_metadata(source: &File, target: &File) -> io::Result<()> {
    target.set_permissions(source.metadata()?.permissions())?;
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        use std::os::unix::fs::MetadataExt;
        let source_meta = source.metadata()?;
        let target_meta = target.metadata()?;
        // Both descriptors remain owned/alive for these synchronous calls.
        if source_meta.uid() != target_meta.uid() || source_meta.gid() != target_meta.gid() {
            let result =
                unsafe { libc::fchown(target.as_raw_fd(), source_meta.uid(), source_meta.gid()) };
            if result != 0 {
                return Err(io::Error::last_os_error());
            }
        }
        let result = unsafe {
            libc::fcopyfile(
                source.as_raw_fd(),
                target.as_raw_fd(),
                std::ptr::null_mut(),
                libc::COPYFILE_ACL | libc::COPYFILE_XATTR,
            )
        };
        if result != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}
