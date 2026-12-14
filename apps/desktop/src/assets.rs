//! Pages and resources served to the webviews. Shell pages come from the binary;
//! document images are read through the runtime, which enforces the session's
//! resource rules, on a worker thread so a slow disk never blocks the window.
use lino_runtime::DocumentRuntime;
use std::{
    borrow::Cow,
    collections::HashMap,
    sync::{Arc, Mutex},
};
use wry::{
    http::{header::CONTENT_TYPE, Request, Response, StatusCode},
    RequestAsyncResponder,
};

include!(concat!(env!("OUT_DIR"), "/assets.rs"));

pub const SCHEME: &str = "lino";
pub const IMAGE_SCHEME: &str = "ot-image";
pub const APPEARANCE_SCHEME: &str = "ot-appearance";

/// The URL of an embedded page; custom schemes have a different origin form on Windows.
pub fn page(path: &str) -> String {
    if cfg!(windows) {
        format!("http://{SCHEME}.localhost/{path}")
    } else {
        format!("{SCHEME}://localhost/{path}")
    }
}

pub fn missing() -> bool {
    FILES.is_empty()
}

fn mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        // Module workers such as PDF.js's load only with a JavaScript type.
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "pdf" => "application/pdf",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "png" => "image/png",
        // PDF.js's image decoders compile only from a WebAssembly response.
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn respond(
    status: StatusCode,
    mime: &str,
    body: Cow<'static, [u8]>,
) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, mime)
        .body(body)
        .unwrap_or_else(|_| Response::new(Cow::Borrowed(&[])))
}

/// Each tab's last compiled PDF and log, served to its preview at
/// `editor/compiled/<tab>.pdf` and `editor/compiled/<tab>.log`, and the PDF a reading
/// tab shows, at `editor/reading/<tab>.pdf` (kept as `reading/<tab>.pdf`), and the PDF a
/// tab's Papers page is reading for its identifier, at `editor/identify/<tab>.pdf`.
pub type CompiledPdfs = Arc<Mutex<HashMap<String, Arc<Vec<u8>>>>>;

pub fn serve(request: Request<Vec<u8>>, pdfs: &CompiledPdfs) -> Response<Cow<'static, [u8]>> {
    let path = request.uri().path().trim_start_matches('/');
    let held = path.strip_prefix("editor/compiled/").or_else(|| {
        path.strip_prefix("editor/")
            .filter(|name| name.starts_with("reading/") || name.starts_with("identify/"))
    });
    if let Some(name) = held {
        let bytes = pdfs.lock().ok().and_then(|files| files.get(name).cloned());
        let kind = if name.ends_with(".pdf") {
            "application/pdf"
        } else {
            "text/plain; charset=utf-8"
        };
        return match bytes {
            Some(bytes) => respond(StatusCode::OK, kind, Cow::Owned(bytes.to_vec())),
            None => respond(
                StatusCode::NOT_FOUND,
                "text/plain",
                Cow::Borrowed(b"Not found"),
            ),
        };
    }
    match FILES.iter().find(|(name, _)| *name == path) {
        Some((name, bytes)) => respond(StatusCode::OK, mime(name), Cow::Borrowed(bytes)),
        None => respond(
            StatusCode::NOT_FOUND,
            "text/plain",
            Cow::Borrowed(b"Not found"),
        ),
    }
}

fn decode(value: &str) -> String {
    let hex = |byte: u8| (byte as char).to_digit(16).map(|digit| digit as u8);
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'%' if index + 2 < bytes.len() => {
                if let (Some(high), Some(low)) = (hex(bytes[index + 1]), hex(bytes[index + 2])) {
                    out.push(high * 16 + low);
                    index += 3;
                    continue;
                }
                out.push(b'%');
            }
            b'+' => out.push(b' '),
            byte => out.push(byte),
        }
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn query(request: &Request<Vec<u8>>, key: &str) -> Option<String> {
    request.uri().query()?.split('&').find_map(|pair| {
        let (name, value) = pair.split_once('=')?;
        (name == key).then(|| decode(value))
    })
}

/// `ot-image://local/image?session=…&file=…&source=…`, the URL form the editor already uses.
pub fn serve_image(
    runtime: Arc<DocumentRuntime>,
    request: Request<Vec<u8>>,
    responder: RequestAsyncResponder,
) {
    std::thread::spawn(move || {
        let (Some(session), Some(source)) = (query(&request, "session"), query(&request, "source"))
        else {
            return responder.respond(respond(
                StatusCode::BAD_REQUEST,
                "text/plain",
                Cow::Borrowed(b""),
            ));
        };
        if request.uri().path() != "/image" || source.len() > 8192 {
            return responder.respond(respond(
                StatusCode::BAD_REQUEST,
                "text/plain",
                Cow::Borrowed(b""),
            ));
        }
        let file = query(&request, "file").filter(|value| !value.is_empty());
        match runtime.read_image(&session, file.as_deref(), &source) {
            Ok(image) => responder.respond(respond(
                StatusCode::OK,
                &image.mime,
                Cow::Owned(image.bytes),
            )),
            Err(error) => responder.respond(respond(
                StatusCode::NOT_FOUND,
                "text/plain",
                Cow::Owned(error.message.into_bytes()),
            )),
        }
    });
}

/// `ot-appearance://local/background?asset=…`: the chosen background image, and only that file.
pub fn serve_background(
    runtime: &DocumentRuntime,
    request: Request<Vec<u8>>,
    responder: RequestAsyncResponder,
) {
    let chosen = runtime
        .preferences()
        .map(|snapshot| snapshot.values.background_image)
        .unwrap_or_default();
    let asked = query(&request, "asset").unwrap_or_default();
    std::thread::spawn(move || {
        let path = std::path::Path::new(&asked);
        let allowed = !asked.is_empty() && asked == chosen && request.uri().path() == "/background";
        let bytes = allowed
            .then(|| {
                std::fs::metadata(path)
                    .ok()
                    .filter(|meta| meta.len() <= 32 * 1024 * 1024)
            })
            .flatten()
            .and_then(|_| std::fs::read(path).ok());
        match bytes {
            Some(bytes) => {
                let mime = match path
                    .extension()
                    .and_then(|value| value.to_str())
                    .unwrap_or_default()
                    .to_lowercase()
                    .as_str()
                {
                    "jpg" | "jpeg" => "image/jpeg",
                    "gif" => "image/gif",
                    "webp" => "image/webp",
                    "svg" => "image/svg+xml",
                    "heic" => "image/heic",
                    "avif" => "image/avif",
                    "tif" | "tiff" => "image/tiff",
                    "bmp" => "image/bmp",
                    _ => "image/png",
                };
                responder.respond(respond(StatusCode::OK, mime, Cow::Owned(bytes)))
            }
            None => responder.respond(respond(
                StatusCode::NOT_FOUND,
                "text/plain",
                Cow::Borrowed(b""),
            )),
        }
    });
}
