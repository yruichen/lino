//! PDF export and printing, as the macOS host does them: Paged.js paginates the exported
//! page in a hidden window, WebKit draws each measured page as one PDF page, and PDFKit
//! joins them and prints that same document. Other platforms report that it is missing.
use crate::{export::Format, host::Host, UserEvent};
use lino_protocol::SaveTarget;
use lino_runtime::export::ExportJob;
#[cfg(target_os = "macos")]
use serde_json::{json, Value};
use std::sync::Arc;
#[cfg(target_os = "macos")]
use std::sync::Mutex;
use tao::{event_loop::EventLoopWindowTarget, window::WindowId};

pub struct PrintRequest {
    pub owner: crate::host::TabId,
    // Only the macOS pagination reads the page and its format.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub format: Format,
    pub job: Arc<ExportJob>,
    pub target: Option<SaveTarget>,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub html: String,
}

#[cfg(target_os = "macos")]
pub struct PrintSurface {
    request: PrintRequest,
    _window: tao::window::Window,
    view: wry::WebView,
    paper: Paper,
    rects: Vec<(f64, f64)>,
    next: usize,
    document: objc2::rc::Retained<objc2_pdf_kit::PDFDocument>,
}
#[cfg(not(target_os = "macos"))]
pub struct PrintSurface;

#[cfg(target_os = "macos")]
#[derive(Clone, Copy)]
struct Paper {
    width: f64,
    height: f64,
    top: f64,
    right: f64,
    bottom: f64,
    left: f64,
}

#[cfg(target_os = "macos")]
fn paper() -> Paper {
    let info = objc2_app_kit::NSPrintInfo::sharedPrintInfo();
    let size = info.paperSize();
    Paper {
        width: size.width,
        height: size.height,
        top: info.topMargin(),
        right: info.rightMargin(),
        bottom: info.bottomMargin(),
        left: info.leftMargin(),
    }
}

impl Host {
    pub fn paginate(
        &mut self,
        owner: crate::host::TabId,
        format: Format,
        job: Arc<ExportJob>,
        target: Option<SaveTarget>,
        html: String,
    ) {
        self.notice(owner, "Laying out pages…");
        self.print_requests.push(PrintRequest {
            owner,
            format,
            job,
            target,
            html,
        });
    }

    #[cfg(not(target_os = "macos"))]
    pub fn start_print(&mut self, _: &EventLoopWindowTarget<UserEvent>, request: PrintRequest) {
        self.finish_export(
            request.owner,
            &request.job,
            request.target,
            Err("PDF export and printing are not available on this platform yet.".into()),
        );
    }
    #[cfg(not(target_os = "macos"))]
    pub fn print_loaded(&mut self, _: WindowId) {}
    #[cfg(not(target_os = "macos"))]
    pub fn print_message(&mut self, _: WindowId, _: &str) {}
    #[cfg(not(target_os = "macos"))]
    pub fn print_page(&mut self, _: WindowId, _: Result<Vec<u8>, String>) {}

    /// A hidden window sized like the paper gives the page normal layout without
    /// touching the document window.
    #[cfg(target_os = "macos")]
    pub fn start_print(
        &mut self,
        target: &EventLoopWindowTarget<UserEvent>,
        request: PrintRequest,
    ) {
        use tao::{dpi::LogicalSize, window::WindowBuilder};
        let paper = paper();
        let (width, height) = (paper.width * 4.0 / 3.0, paper.height * 4.0 / 3.0);
        // WebKit pauses animation frames, which Paged.js waits on, in hidden or covered
        // windows. Keep this one on screen, floating above the document windows, but fully
        // transparent and ignoring the mouse, so nothing visible changes during layout.
        let window = match WindowBuilder::new()
            .with_decorations(false)
            .with_focused(false)
            .with_inner_size(LogicalSize::new(width, height))
            .build(target)
        {
            Ok(window) => {
                use tao::platform::macos::WindowExtMacOS;
                // SAFETY: tao hands out its live NSWindow, adjusted on the main thread.
                let native = unsafe { &*(window.ns_window() as *const objc2_app_kit::NSWindow) };
                native.setAlphaValue(0.0);
                native.setIgnoresMouseEvents(true);
                native.setLevel(objc2_app_kit::NSFloatingWindowLevel);
                native.orderFront(None);
                window
            }
            Err(error) => {
                return self.finish_export(
                    request.owner,
                    &request.job,
                    request.target,
                    Err(error.to_string()),
                )
            }
        };
        let id = window.id();
        let (load_proxy, page_proxy) = (
            Mutex::new(self.proxy.clone()),
            Mutex::new(self.proxy.clone()),
        );
        // A layout that never finishes reports an error instead of leaving the export waiting.
        let timeout = Mutex::new(self.proxy.clone());
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(60));
            if let Ok(proxy) = timeout.lock() {
                let _ = proxy.send_event(UserEvent::PrintMessage(
                    id,
                    r#"{"kind":"failed","message":"Laying out the pages took too long."}"#.into(),
                ));
            }
        });
        let view = wry::WebViewBuilder::new()
            .with_html(request.html.clone())
            // A layout page takes no input; a focused one would bring Lino forward.
            .with_focused(false)
            .with_bounds(wry::Rect {
                position: tao::dpi::LogicalPosition::new(0.0, 0.0).into(),
                size: LogicalSize::new(width, height).into(),
            })
            .with_on_page_load_handler(move |event, _| {
                if matches!(event, wry::PageLoadEvent::Finished) {
                    if let Ok(proxy) = load_proxy.lock() {
                        let _ = proxy.send_event(UserEvent::PrintLoaded(id));
                    }
                }
            })
            .with_ipc_handler(move |message| {
                if let Ok(proxy) = page_proxy.lock() {
                    let _ = proxy.send_event(UserEvent::PrintMessage(id, message.into_body()));
                }
            })
            .build_as_child(&window);
        let view = match view {
            Ok(view) => view,
            Err(error) => {
                return self.finish_export(
                    request.owner,
                    &request.job,
                    request.target,
                    Err(error.to_string()),
                )
            }
        };
        // SAFETY: an empty PDF document, filled page by page on the main thread.
        let document = unsafe { objc2_pdf_kit::PDFDocument::new() };
        self.prints.insert(
            id,
            PrintSurface {
                request,
                _window: window,
                view,
                paper,
                rects: Vec::new(),
                next: 0,
                document,
            },
        );
    }
    #[cfg(target_os = "macos")]
    pub fn print_loaded(&mut self, id: WindowId) {
        let Some(surface) = self.prints.get(&id) else {
            return;
        };
        let script = crate::assets::FILES
            .iter()
            .find(|(path, _)| *path == "editor/print.js")
            .map(|(_, bytes)| String::from_utf8_lossy(bytes).into_owned())
            .unwrap_or_default();
        let paper = surface.paper;
        let settings = json!({
            "width": paper.width, "height": paper.height, "top": paper.top,
            "right": paper.right, "bottom": paper.bottom, "left": paper.left,
        });
        let _ = surface.view.evaluate_script(&format!(
            "(() => {{ const fail = error => window.ipc.postMessage(JSON.stringify({{ kind: 'failed', message: String(error) }}));\
             try {{ {script};window.LinoPrint=LinoPrint;\
             window.LinoPrint.paginate({settings})\
             .then(result => window.ipc.postMessage(JSON.stringify({{ kind: 'pages', result }})), fail); }}\
             catch (error) {{ fail(error); }} }})();"
        ));
    }
    #[cfg(target_os = "macos")]
    pub fn print_message(&mut self, id: WindowId, body: &str) {
        let message: Value = serde_json::from_str(body).unwrap_or_default();
        let Some(surface) = self.prints.get_mut(&id) else {
            return;
        };
        if message["kind"] != "pages" {
            let error = message["message"]
                .as_str()
                .unwrap_or("The pages cannot be laid out.")
                .to_owned();
            return self.end_print(id, Err(error));
        }
        surface.rects = message["result"]["rects"]
            .as_array()
            .map(|rects| {
                rects
                    .iter()
                    .filter_map(|rect| Some((rect["left"].as_f64()?, rect["top"].as_f64()?)))
                    .collect()
            })
            .unwrap_or_default();
        if surface.rects.is_empty() {
            return self.end_print(id, Err("The document has no pages to print.".into()));
        }
        // Paged.js measures in CSS pixels; WebKit's PDF rectangles are in points.
        // SAFETY: the web view is alive and used on the main thread.
        unsafe { wry::WebViewExtMacOS::webview(&surface.view).setPageZoom(72.0 / 96.0) };
        self.next_page(id);
    }
    #[cfg(target_os = "macos")]
    fn next_page(&mut self, id: WindowId) {
        use objc2_core_foundation::{CGPoint, CGRect, CGSize};
        use wry::WebViewExtMacOS;
        let Some(surface) = self.prints.get(&id) else {
            return;
        };
        let Some(&(left, top)) = surface.rects.get(surface.next) else {
            return self.end_print(id, Ok(()));
        };
        let Some(main) = objc2::MainThreadMarker::new() else {
            return;
        };
        let scale = 72.0 / 96.0;
        // SAFETY: configuration and web view are used on the main thread; WebKit keeps the block.
        unsafe {
            let configuration = objc2_web_kit::WKPDFConfiguration::new(main);
            configuration.setRect(CGRect::new(
                CGPoint::new(left * scale, top * scale),
                CGSize::new(surface.paper.width, surface.paper.height),
            ));
            let proxy = Mutex::new(self.proxy.clone());
            let block = block2::RcBlock::new(
                move |data: *mut objc2_foundation::NSData, _: *mut objc2_foundation::NSError| {
                    let page = data
                        .as_ref()
                        .map(|data| data.to_vec())
                        .ok_or_else(|| "A page cannot be drawn.".to_string());
                    if let Ok(proxy) = proxy.lock() {
                        let _ = proxy.send_event(UserEvent::PrintPage(id, page));
                    }
                },
            );
            surface
                .view
                .webview()
                .createPDFWithConfiguration_completionHandler(Some(&configuration), &block);
        }
    }
    #[cfg(target_os = "macos")]
    pub fn print_page(&mut self, id: WindowId, page: Result<Vec<u8>, String>) {
        use objc2::AllocAnyThread;
        let Some(surface) = self.prints.get_mut(&id) else {
            return;
        };
        let added = page.and_then(|bytes| {
            let data = objc2_foundation::NSData::with_bytes(&bytes);
            // SAFETY: PDFKit reads the single-page PDF WebKit produced; used on the main thread.
            unsafe {
                let single = objc2_pdf_kit::PDFDocument::initWithData(
                    objc2_pdf_kit::PDFDocument::alloc(),
                    &data,
                )
                .filter(|single| single.pageCount() == 1)
                .ok_or("A page cannot be read back.")?;
                let page = single.pageAtIndex(0).ok_or("A page cannot be read back.")?;
                surface
                    .document
                    .insertPage_atIndex(&page, surface.document.pageCount());
            }
            Ok(())
        });
        match added {
            Ok(()) => {
                surface.next += 1;
                self.next_page(id);
            }
            Err(error) => self.end_print(id, Err(error)),
        }
    }
    /// Writes the joined PDF, or prints it, then hands the result to the export.
    #[cfg(target_os = "macos")]
    fn end_print(&mut self, id: WindowId, laid_out: Result<(), String>) {
        let Some(surface) = self.prints.remove(&id) else {
            return;
        };
        let PrintSurface {
            request, document, ..
        } = surface;
        let PrintRequest {
            owner,
            format,
            job,
            target,
            ..
        } = request;
        if let Err(error) = laid_out {
            return self.finish_export(owner, &job, target, Err(error));
        }
        if format == Format::Pdf {
            // SAFETY: the finished document is read on the main thread.
            let bytes = unsafe { document.dataRepresentation() }
                .map(|data| data.to_vec())
                .filter(|bytes| bytes.starts_with(b"%PDF-"))
                .ok_or_else(|| "The PDF cannot be written.".to_string());
            return self.finish_export(owner, &job, target, bytes);
        }
        if let Err(error) = job.begin_print() {
            return self.finish_export(owner, &job, None, Err(error.message));
        }
        // SAFETY: the print operation runs modally on the main thread over the finished document.
        let printed = unsafe {
            let info = objc2_app_kit::NSPrintInfo::sharedPrintInfo();
            document
                .printOperationForPrintInfo_scalingMode_autoRotate(
                    Some(&info),
                    objc2_pdf_kit::PDFPrintScalingMode::PageScaleToFit,
                    true,
                    objc2::MainThreadMarker::new_unchecked(),
                )
                .map(|operation| {
                    operation.setShowsPrintPanel(true);
                    operation.setShowsProgressPanel(true);
                    operation.runOperation()
                })
                .unwrap_or(false)
        };
        let _ = job.finish_print(printed);
        if printed {
            return self.finish_export(owner, &job, None, Ok(Vec::new()));
        }
        self.call(owner, "cancelExport", vec![], |_, _, _| {});
        self.end(owner);
        self.notice(owner, "Printing cancelled");
    }
}
