use crate::{
    dispatch::{error, number, storage_error},
    DocumentRuntime,
};
use lino_adapters::assets::{read_selected, resolve_image_path, FileAssets};
use lino_application::{
    assets::{AssetPort, ImageContent},
    document_types::DocumentKind,
};
use lino_document::SessionId;
use lino_protocol::{ErrorCode, WireError};
use std::path::Path;

impl DocumentRuntime {
    pub fn copy_save_images(
        &self,
        session: &str,
        expected_file: Option<&str>,
        request: lino_protocol::SaveImagesRequest,
    ) -> Result<(), WireError> {
        let _gate = self
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        if request.sources.len() > 4096 || request.sources.iter().any(|source| source.len() > 4096)
        {
            return Err(error(
                ErrorCode::ResourceLimit,
                "Too many or oversized image resources",
                false,
            ));
        }
        self.validate_target(&request.target)?;
        let ticket = self
            .lock()?
            .save_resources(SessionId(number(session)?), number(&request.ticket_id)?)
            .map_err(crate::dispatch::document_error)?;
        if ticket.request.target.0 != number(&request.target.file_ref)?
            || ticket.request.expected.as_ref().map(|value| &value.0)
                != request.target.expected_version.as_ref()
        {
            return Err(error(
                ErrorCode::InvalidTicket,
                "Resource target does not match the saved snapshot",
                false,
            ));
        }
        let assets = self.assets(session, expected_file)?;
        let target = self
            .resources
            .path(ticket.request.target)
            .map_err(storage_error)?;
        assets
            .copy_to(&target, &request.sources)
            .map_err(storage_error)
    }
    fn assets(&self, session: &str, expected_file: Option<&str>) -> Result<FileAssets, WireError> {
        let file = self
            .info(SessionId(number(session)?))?
            .file
            .ok_or_else(|| {
                error(
                    ErrorCode::NotSaved,
                    "Save the document before using local image resources",
                    false,
                )
            })?;
        if expected_file.map(number).transpose()? != Some(file.0) {
            return Err(error(
                ErrorCode::StaleRevision,
                "The document image location changed; retry from the current view",
                false,
            ));
        }
        FileAssets::for_document(&self.resources.path(file).map_err(storage_error)?)
            .map_err(storage_error)
    }
    pub fn read_image(
        &self,
        session: &str,
        expected_file: Option<&str>,
        source: &str,
    ) -> Result<ImageContent, WireError> {
        let _gate = self
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        let path = self.image_location(session, expected_file, source)?;
        read_selected(&path).map_err(storage_error)
    }
    pub fn import_image(
        &self,
        session: &str,
        expected_file: Option<&str>,
        name: &str,
        bytes: &[u8],
    ) -> Result<String, WireError> {
        let _gate = self
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        self.assets(session, expected_file)?
            .import_image(name, bytes)
            .map_err(storage_error)
    }
    /// Brings an image dropped into a LaTeX document into its project: copied into
    /// `figures/` beside `main` (or beside the document when it has no main file), and
    /// answered with its path from there, as `\includegraphics` reads it. An image already
    /// under that folder is not copied. Only PNG and JPEG, which every engine includes.
    pub fn import_figure(
        &self,
        session: &str,
        expected_file: Option<&str>,
        source: &Path,
        main: Option<&Path>,
    ) -> Result<String, WireError> {
        let source = source
            .canonicalize()
            .map_err(|e| storage_error(lino_application::ports::StorageError::Io(e.to_string())))?;
        let image = read_selected(&source).map_err(storage_error)?;
        if !matches!(image.mime.as_str(), "image/png" | "image/jpeg") {
            return Err(error(
                ErrorCode::UnsupportedFile,
                "LaTeX includes PNG and JPEG images: save this one in one of those formats first.",
                false,
            ));
        }
        let _gate = self
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        let file = self
            .info(SessionId(number(session)?))?
            .file
            .ok_or_else(|| {
                error(
                    ErrorCode::NotSaved,
                    "Save the document first, so the image can be copied into its project.",
                    false,
                )
            })?;
        if expected_file.map(number).transpose()? != Some(file.0) {
            return Err(error(
                ErrorCode::StaleRevision,
                "The document moved; drop the image again.",
                false,
            ));
        }
        let document = self.resources.path(file).map_err(storage_error)?;
        let base = main
            .and_then(Path::parent)
            .or_else(|| document.parent())
            .ok_or_else(|| error(ErrorCode::Internal, "The document has no folder", false))?;
        let base = base.canonicalize().unwrap_or_else(|_| base.to_path_buf());
        if let Ok(inside) = source.strip_prefix(&base) {
            return Ok(inside
                .components()
                .map(|part| part.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/"));
        }
        let name = source
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("figure");
        FileAssets::in_folder(&base, "figures")
            .and_then(|assets| assets.import_image(name, &image.bytes))
            .map_err(storage_error)
    }
    pub fn import_image_file(
        &self,
        session: &str,
        expected_file: Option<&str>,
        path: &Path,
    ) -> Result<String, WireError> {
        // Called only from an explicit host file selection, never a Web path.
        let path = path
            .canonicalize()
            .map_err(|e| storage_error(lino_application::ports::StorageError::Io(e.to_string())))?;
        let image = read_selected(&path).map_err(storage_error)?;
        if self.preferences()?.values.image_insertion == "reference" {
            let _gate = self
                .file_gate
                .lock()
                .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
            let info = self.info(SessionId(number(session)?))?;
            if expected_file.map(number).transpose()? != info.file.map(|f| f.0) {
                return Err(error(
                    ErrorCode::StaleRevision,
                    "Image location changed",
                    false,
                ));
            }
            return Ok(path.to_string_lossy().into_owned());
        }
        self.import_image(
            session,
            expected_file,
            path.file_name().and_then(|s| s.to_str()).unwrap_or("image"),
            &image.bytes,
        )
    }
    pub fn image_path(
        &self,
        session: &str,
        expected_file: Option<&str>,
        source: &str,
    ) -> Result<String, WireError> {
        let _gate = self
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        let path = self.image_location(session, expected_file, source)?;
        read_selected(&path).map_err(storage_error)?;
        Ok(path.to_string_lossy().into_owned())
    }
    fn image_location(
        &self,
        session: &str,
        expected_file: Option<&str>,
        source: &str,
    ) -> Result<std::path::PathBuf, WireError> {
        let info = self.info(SessionId(number(session)?))?;
        if expected_file.map(number).transpose()? != info.file.map(|f| f.0) {
            return Err(error(
                ErrorCode::StaleRevision,
                "Image location changed",
                false,
            ));
        }
        let path = info
            .file
            .map(|file| self.resources.path(file))
            .transpose()
            .map_err(storage_error)?;
        let directory = path.as_ref().and_then(|p| p.parent());
        if directory.is_none() && !Path::new(source).is_absolute() {
            return Err(error(
                ErrorCode::NotSaved,
                "Open or save the document to locate relative images",
                false,
            ));
        }
        resolve_image_path(directory, source).map_err(storage_error)
    }
    pub fn document_link_path(
        &self,
        session: &str,
        expected_file: Option<&str>,
        source: &str,
    ) -> Result<String, WireError> {
        let _gate = self
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        let path = self
            .assets(session, expected_file)?
            .resolve(source)
            .map_err(storage_error)?;
        // A PDF opens for reading, as a quote's page link asks.
        if let Some(extension) = path.extension().and_then(|value| value.to_str()) {
            if !DocumentKind::supports_extension(extension)
                && !lino_application::reading::readable_extension(extension)
            {
                return Err(error(
                    ErrorCode::UnsupportedOperation,
                    "This local link is not a supported text document",
                    false,
                ));
            }
        }
        Ok(path.to_string_lossy().into_owned())
    }
}
