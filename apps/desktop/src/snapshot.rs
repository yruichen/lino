//! Renders the page to a PNG for visual verification, through WebKit's own
//! snapshot so composited layers such as floating panels are included.
use block2::RcBlock;
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
use objc2_foundation::{NSDictionary, NSError};
use std::{cell::Cell, path::PathBuf};
use wry::{WebView, WebViewExtMacOS};

fn encode(image: *mut NSImage, path: &PathBuf) -> Result<(), String> {
    // SAFETY: WebKit passes either a valid image or null.
    let image = unsafe { image.as_ref() }.ok_or("WebKit returned no snapshot")?;
    let tiff = image
        .TIFFRepresentation()
        .ok_or("The snapshot cannot be read")?;
    let bitmap =
        NSBitmapImageRep::imageRepWithData(&tiff).ok_or("The snapshot cannot be decoded")?;
    // SAFETY: an empty property dictionary is valid for every file type.
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }
    .ok_or("The snapshot cannot be encoded")?;
    std::fs::write(path, png.to_vec()).map_err(|error| error.to_string())
}

/// Calls `done` on the main thread once the PNG is written or has failed.
pub fn capture(page: &WebView, path: PathBuf, done: impl FnOnce(Result<(), String>) + 'static) {
    let done = Cell::new(Some(done));
    let block = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
        if let Some(done) = done.take() {
            done(encode(image, &path));
        }
    });
    // SAFETY: the web view is alive for the call; WebKit retains the block until it runs.
    unsafe {
        page.webview()
            .takeSnapshotWithConfiguration_completionHandler(None, &block)
    };
}
