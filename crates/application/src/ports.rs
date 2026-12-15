use crate::compile::{CompileError, CompileOutcome, CompileRequest};
use lino_document::{FileRef, Snapshot, TextFormat};
use std::{fmt, sync::atomic::AtomicBool};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DiskVersion(pub String);

#[derive(Clone, Debug)]
pub struct LoadedFile {
    pub text: String,
    pub format: TextFormat,
    pub version: DiskVersion,
    pub label: String,
}

#[derive(Clone, Debug)]
pub struct StorageCommit {
    pub target: FileRef,
    /// None means the target must still be absent.
    pub expected: Option<DiskVersion>,
    pub snapshot: Snapshot,
    pub format: TextFormat,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StorageError {
    NotFound,
    Denied,
    ChangedExternally,
    UnsupportedEncoding,
    UnsupportedFile,
    LimitExceeded,
    Io(String),
}
impl fmt::Display for StorageError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{self:?}")
    }
}
impl std::error::Error for StorageError {}

pub trait CompilerPort: Send + Sync {
    fn is_available(&self, _profile: crate::compile::CompileProfile) -> bool {
        true
    }

    /// Keeps each project's build files under `root` between compiles, so a recompile
    /// reruns only what changed. Without one, every compile starts from nothing.
    fn configure_cache(&self, _root: std::path::PathBuf) {}

    /// The PDF a cached earlier build of `root` with `profile` left, and when it was
    /// written, so a project reopened later shows its last result before it recompiles.
    fn last_pdf(
        &self,
        _root: &std::path::Path,
        _profile: crate::compile::CompileProfile,
    ) -> Option<(Vec<u8>, std::time::SystemTime)> {
        None
    }

    /// The labels, and what each printed as, that the same cached build left, so a
    /// reopened project's references read as numbers before it recompiles.
    fn last_symbols(
        &self,
        _root: &std::path::Path,
        _profile: crate::compile::CompileProfile,
    ) -> crate::compile::ProjectSymbols {
        crate::compile::ProjectSymbols::default()
    }

    fn compile(
        &self,
        request: &CompileRequest,
        cancelled: &AtomicBool,
    ) -> Result<CompileOutcome, CompileError>;
}

pub trait StoragePort: Send + Sync {
    fn load(&self, file: FileRef) -> Result<LoadedFile, StorageError>;
    fn inspect(&self, file: FileRef) -> Result<Option<DiskVersion>, StorageError>;
    /// The boolean reports whether file AND directory synchronization succeeded.
    fn commit(&self, request: &StorageCommit) -> Result<(DiskVersion, bool), StorageError>;
}
