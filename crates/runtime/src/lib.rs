//! Shared document service composition and protocol dispatch.

mod assets;
pub mod citations;
mod compile;
mod composition;
mod dispatch;
mod events;
pub mod export;
mod external;
pub mod history;
pub mod library;
pub mod literature;
pub mod pictures;
mod preferences;
mod projects;
pub mod reading;
mod recovery;
mod scheduler;
mod sessions;
mod shutdown;
pub mod updates;

pub use compile::{profile_named, CompileJob, LastBuild, PdfPositions};
pub use composition::DocumentRuntime;
pub use external::DocumentWatch;
pub use projects::LatexProject;

pub mod workspace;

pub mod navigation;
