//! Export and printing, in the macOS host's order: freeze the exported revision, choose
//! a destination, let the editor render a self-contained page with its images inlined,
//! then commit the bytes through the runtime (or paginate them for PDF and printing).
use crate::host::Host;
use crate::host::TabId;
use lino_runtime::export::ExportJob;
use serde_json::{json, Map, Value};
use std::{io::Cursor, sync::Arc};

#[derive(Clone, Copy, PartialEq)]
pub enum Format {
    Html,
    /// A web page of full-window slides, one per part of the document.
    Slides,
    Pdf,
    Print,
    /// A Word document, built by the editor from the same rendered page as HTML.
    Docx,
    /// A LaTeX document, written by the editor from the Markdown source itself.
    Latex,
    /// An EPUB e-book, built by the editor from the same rendered page as HTML.
    Epub,
}

fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let value = (chunk[0] as u32) << 16
            | (*chunk.get(1).unwrap_or(&0) as u32) << 8
            | *chunk.get(2).unwrap_or(&0) as u32;
        for index in 0..4 {
            if index <= chunk.len() {
                out.push(TABLE[(value >> (18 - index * 6) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// The bytes of standard base64, as the editor hands over a Word document.
pub fn decode_base64(text: &str) -> Result<Vec<u8>, String> {
    let value = |byte: u8| match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    };
    let text = text.trim_end_matches('=').as_bytes();
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    for chunk in text.chunks(4) {
        if chunk.len() == 1 {
            return Err("The export could not be prepared. Try again.".into());
        }
        let mut bits = 0u32;
        for (index, byte) in chunk.iter().enumerate() {
            let digit = value(*byte).ok_or("The export could not be prepared. Try again.")?;
            bits |= (digit as u32) << (18 - index * 6);
        }
        out.extend_from_slice(&bits.to_be_bytes()[1..chunk.len()]);
    }
    Ok(out)
}

fn mime_for(path: &str) -> &'static str {
    match path
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => "image/png",
    }
}

/// Everything rendering needs that lives outside the editor: math styles with their
/// licence, the page backdrop, and each image as data with its natural width.
fn resources(
    job: &ExportJob,
    images: &[Value],
    background: &str,
) -> Result<(Value, Value, String), String> {
    let mut inlined = Map::new();
    let mut widths = Map::new();
    let mut total = 0usize;
    for image in images.iter().filter_map(Value::as_str) {
        let content = job
            .read_image(image)
            .map_err(|_| format!("The image “{image}” cannot be read for export."))?;
        total += content.bytes.len();
        if total > 16 * 1024 * 1024 {
            return Err("The document's images are too large to export together.".into());
        }
        if let Ok((width, _)) = image::ImageReader::new(Cursor::new(&content.bytes))
            .with_guessed_format()
            .map_err(|_| ())
            .and_then(|reader| reader.into_dimensions().map_err(|_| ()))
        {
            widths.insert(image.into(), json!(width));
        }
        inlined.insert(
            image.into(),
            json!(format!(
                "data:{};base64,{}",
                content.mime,
                base64(&content.bytes)
            )),
        );
    }
    let backdrop = if background.is_empty() {
        String::new()
    } else {
        std::fs::read(background)
            .map(|bytes| format!("data:{};base64,{}", mime_for(background), base64(&bytes)))
            .unwrap_or_default()
    };
    Ok((Value::Object(inlined), Value::Object(widths), backdrop))
}

fn math_css() -> String {
    let file = |name: &str| {
        crate::assets::FILES
            .iter()
            .find(|(path, _)| *path == name)
            .map(|(_, bytes)| String::from_utf8_lossy(bytes).into_owned())
            .unwrap_or_default()
    };
    let licence = file("licenses/KaTeX.txt").replace("*/", "* /");
    format!(
        "{}\n/* KaTeX styles and fonts:\n{licence}\n*/",
        file("editor/math.css")
    )
}

impl Host {
    pub fn notice(&self, id: TabId, text: &str) {
        self.shell_update(id, json!({ "notice": text }));
    }
    pub fn export(&mut self, id: TabId, format: Format) {
        if !self.begin(id) {
            return;
        }
        self.call(id, "exportIdentity", vec![], move |host, id, identity| {
            let started = identity.and_then(|identity| {
                let field = |name: &str| identity[name].as_str().unwrap_or_default().to_owned();
                host.runtime
                    .begin_export(&field("session_id"), &field("epoch"), &field("revision"))
                    .map_err(|error| error.message)
            });
            let job = match started.and_then(|job| {
                let source = job.source().map_err(|error| error.message)?;
                Ok((
                    job,
                    serde_json::to_string(&source).map_err(|error| error.to_string())?,
                ))
            }) {
                Ok(job) => job,
                Err(error) => {
                    host.call(id, "endExportCapture", vec![], |_, _, _| {});
                    host.end(id);
                    return host.report(
                        id,
                        if error.contains("not_saved") {
                            "Save the document before exporting."
                        } else {
                            &error
                        },
                    );
                }
            };
            host.call(id, "endExportCapture", vec![], |_, _, _| {});
            host.export_to(id, format, job.0, job.1);
        });
    }
    fn export_to(&mut self, id: TabId, format: Format, job: Arc<ExportJob>, source: String) {
        let label = self
            .tabs
            .get(&id)
            .and_then(|doc| doc.document.label.clone())
            .unwrap_or_else(|| "Untitled".into());
        let stem = label
            .rsplit_once('.')
            .map(|(stem, _)| stem.to_owned())
            .unwrap_or(label);
        let target = match format {
            Format::Print => None,
            Format::Html
            | Format::Pdf
            | Format::Docx
            | Format::Latex
            | Format::Slides
            | Format::Epub => {
                let (extension, kind) = match format {
                    Format::Html | Format::Slides => ("html", "Web page"),
                    Format::Docx => ("docx", "Word document"),
                    Format::Latex => ("tex", "LaTeX document"),
                    Format::Epub => ("epub", "EPUB book"),
                    _ => ("pdf", "PDF"),
                };
                let name = if format == Format::Slides {
                    format!("{stem}-slides.{extension}")
                } else {
                    format!("{stem}.{extension}")
                };
                let chosen = if self.options.verifying {
                    self.root(id)
                        .map(|root| std::path::Path::new(&root).join(&name))
                } else {
                    let mut dialog = rfd::FileDialog::new()
                        .add_filter(kind, &[extension])
                        .set_file_name(&name);
                    // A .tex file names its images by their paths from the document, so it
                    // is offered the document's own folder.
                    if format == Format::Latex {
                        if let Some(folder) = self.document_folder(id) {
                            dialog = dialog.set_directory(folder);
                        }
                    }
                    match self.tabs.get(&id) {
                        Some(doc) => dialog.set_parent(doc.window.as_ref()),
                        None => dialog,
                    }
                    .save_file()
                };
                let Some(path) = chosen else {
                    job.cancel();
                    self.end(id);
                    return self
                        .notice(id, &self.text("export.cancelled", "Export cancelled", &[]));
                };
                match self.runtime.save_target(&path) {
                    Ok(target) => Some(target),
                    Err(error) => {
                        job.cancel();
                        self.end(id);
                        return self.report(id, &error.message);
                    }
                }
            }
        };
        self.notice(
            id,
            &self.text("export.rendering", "Preparing your export…", &[]),
        );
        if format == Format::Latex {
            return self.call(
                id,
                "renderLatex",
                vec![json!(source)],
                move |host, id, text| {
                    let bytes =
                        text.map(|text| text.as_str().unwrap_or_default().as_bytes().to_vec());
                    host.finish_export(id, &job, target, bytes);
                },
            );
        }
        let background = self.preferences.values.background_image.clone();
        self.call(
            id,
            "prepareExport",
            vec![json!(source), json!(format == Format::Slides)],
            move |host, id, plan| {
                let prepared = plan.and_then(|plan| {
                    let images = plan["images"].as_array().cloned().unwrap_or_default();
                    let (inlined, widths, backdrop) = resources(&job, &images, &background)?;
                    Ok((plan["job_id"].clone(), inlined, widths, backdrop))
                });
                let (job_id, inlined, widths, backdrop) = match prepared {
                    Ok(prepared) => prepared,
                    Err(error) => return host.finish_export(id, &job, target, Err(error)),
                };
                if format == Format::Epub {
                    // E-book readers draw formulas from MathML, so no math styles go in.
                    return host.call(
                        id,
                        "renderEpub",
                        vec![
                            job_id,
                            json!(inlined.to_string()),
                            json!(widths.to_string()),
                        ],
                        move |host, id, document| {
                            let bytes = document.and_then(|document| {
                                decode_base64(document.as_str().unwrap_or_default())
                            });
                            host.finish_export(id, &job, target, bytes);
                        },
                    );
                }
                if format == Format::Docx {
                    // Word draws formulas itself, so the page's math styles stay out.
                    return host.call(
                        id,
                        "renderDocx",
                        vec![
                            job_id,
                            json!(inlined.to_string()),
                            json!(""),
                            json!(widths.to_string()),
                        ],
                        move |host, id, document| {
                            let bytes = document.and_then(|document| {
                                decode_base64(document.as_str().unwrap_or_default())
                            });
                            host.finish_export(id, &job, target, bytes);
                        },
                    );
                }
                host.call(
                    id,
                    "renderExport",
                    vec![
                        job_id,
                        json!(inlined.to_string()),
                        json!(math_css()),
                        json!(backdrop),
                        json!(widths.to_string()),
                    ],
                    move |host, id, html| match (html, format) {
                        (Ok(html), Format::Html | Format::Slides) => {
                            let html = html.as_str().unwrap_or_default().as_bytes().to_vec();
                            host.finish_export(id, &job, target, Ok(html));
                        }
                        (Ok(html), _) => {
                            let html = html.as_str().unwrap_or_default().to_owned();
                            host.paginate(id, format, job, target, html);
                        }
                        (Err(error), _) => host.finish_export(id, &job, target, Err(error)),
                    },
                );
            },
        );
    }
    /// The folder of the tab's document, when it has been saved.
    fn document_folder(&self, id: TabId) -> Option<std::path::PathBuf> {
        let session = self.tabs.get(&id)?.document.session.clone()?;
        let path = self.runtime.document_path(&session).ok()??;
        std::path::Path::new(&path)
            .parent()
            .map(|folder| folder.to_path_buf())
    }
    /// Commits the exported bytes to the chosen file, or reports why not.
    pub fn finish_export(
        &mut self,
        id: TabId,
        job: &ExportJob,
        target: Option<lino_protocol::SaveTarget>,
        bytes: Result<Vec<u8>, String>,
    ) {
        let outcome = match (bytes, target.clone()) {
            (Ok(bytes), Some(target)) => job
                .commit(target, &bytes)
                .map_err(|error| error.message)
                .map(|durable| {
                    if durable {
                        self.text("export.done", "Exported", &[])
                    } else {
                        self.text(
                            "export.doneUnsynced",
                            "Exported; the disk may not have kept it yet",
                            &[],
                        )
                    }
                }),
            (Ok(_), None) => Ok(self.text("export.printSubmitted", "Sent to printer", &[])),
            (Err(error), _) => {
                job.cancel();
                Err(error)
            }
        };
        if let Some(target) = target {
            let _ = self.runtime.release_save_target(target);
        }
        self.call(id, "cancelExport", vec![], |_, _, _| {});
        self.end(id);
        match outcome {
            Ok(notice) => self.notice(id, &notice),
            Err(error) => self.report(id, &error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{base64, decode_base64};

    #[test]
    fn base64_round_trips() {
        for bytes in [&b""[..], b"h", b"hi", b"hi!", b"\x00\xff\x10 Word"] {
            assert_eq!(decode_base64(&base64(bytes)).unwrap(), bytes);
        }
        assert!(decode_base64("a").is_err());
        assert!(decode_base64("ab$=").is_err());
    }
}
