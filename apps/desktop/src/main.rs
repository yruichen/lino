//! Cross-platform Lino shell. Each window is one page (sidebar, title bar, editor,
//! status line, Quick Open and Settings) over the shared Rust runtime in this process.
//! Document rules stay in the runtime and the editor; the host owns windows, menus,
//! dialogs, files and message routing.
mod assets;
mod documents;
mod export;
mod files;
mod host;
mod i18n;
mod menus;
mod print;
mod resources;
#[cfg(target_os = "macos")]
mod snapshot;
mod theme;

use host::{Host, Initial, Options};
use lino_runtime::DocumentRuntime;
use std::{collections::HashMap, path::PathBuf, sync::Arc, sync::Mutex, time::Instant};
use tao::{
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowId,
};

pub enum UserEvent {
    Page(WindowId, String),
    Menu(String),
    Eval(WindowId, String),
    Opened(WindowId, Result<String, String>, Option<PathBuf>),
    FolderChanged(WindowId),
    FileChanged(WindowId),
    ExternalState(WindowId, String),
    Drop(WindowId, Vec<PathBuf>, (i32, i32)),
    Snapshot(WindowId),
    SnapshotReady(WindowId),
    SnapshotTaken,
    PrintLoaded(WindowId),
    PrintMessage(WindowId, String),
    PrintPage(WindowId, Result<Vec<u8>, String>),
}

fn option(arguments: &[String], name: &str) -> Option<PathBuf> {
    arguments
        .windows(2)
        .find(|pair| pair[0] == name)
        .map(|pair| PathBuf::from(&pair[1]))
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let started = Instant::now();
    let arguments: Vec<String> = std::env::args().collect();
    // `lino-desktop [--data-dir DIR] [--snapshot PNG [--show COMMAND]] [--verify] [FILE…]`
    let files: Vec<PathBuf> = arguments
        .iter()
        .enumerate()
        .skip(1)
        .filter(|(index, argument)| {
            !argument.starts_with("--")
                && !["--data-dir", "--snapshot", "--show"].contains(&arguments[index - 1].as_str())
        })
        .map(|(_, argument)| PathBuf::from(argument))
        .collect();
    if assets::missing() {
        eprintln!("The editor and window pages are not built. Run `npm run desktop:build`.");
        std::process::exit(2);
    }
    let data = option(&arguments, "--data-dir")
        .or_else(|| dirs::data_dir().map(|dir| dir.join("Lino Desktop")))
        .unwrap_or_else(|| PathBuf::from(".lino-desktop"));
    std::fs::create_dir_all(&data)?;
    let runtime = Arc::new(DocumentRuntime::default());
    let preferences = runtime
        .configure_preferences(&data.join("settings.json"), None, None)
        .map_err(|error| error.message)?;
    runtime
        .configure_recovery(&data.join("Recovery"))
        .map_err(|error| error.message)?;
    runtime
        .configure_navigation(&data.join("navigation.json"), vec![])
        .map_err(|error| error.message)?;
    let presentation = std::fs::read(data.join("window.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let menus = menus::build(
        preferences.values.interface_density == "compact",
        &host::locale(&preferences.values),
    )?;
    #[cfg(target_os = "macos")]
    menus.bar.init_for_nsapp();
    let menu_proxy = Mutex::new(proxy.clone());
    muda::MenuEvent::set_event_handler(Some(Arc::new(move |event: muda::MenuEvent| {
        if let Ok(proxy) = menu_proxy.lock() {
            let _ = proxy.send_event(UserEvent::Menu(event.id.0));
        }
    })));

    let verifying = arguments.iter().any(|argument| argument == "--verify");
    let mut host = Host {
        runtime,
        proxy,
        menus,
        preferences,
        windows: HashMap::new(),
        active: None,
        data,
        presentation,
        options: Options {
            started,
            timing: std::env::var_os("LINO_TIMING").is_some(),
            show: option(&arguments, "--show").map(|value| value.to_string_lossy().into_owned()),
            snapshot: option(&arguments, "--snapshot"),
            verify: verifying,
            verifying,
        },
        pending: Vec::new(),
        prints: HashMap::new(),
        print_requests: Vec::new(),
        quitting: false,
        exit: false,
    };
    // Drafts kept from an earlier session come first; automated runs leave them alone.
    if !verifying && host.options.snapshot.is_none() {
        host.restore_drafts(false);
    }
    if files.is_empty() && host.pending.is_empty() {
        host.pending.push(Initial::New);
    }
    host.pending.extend(files.into_iter().map(Initial::Open));

    event_loop.run(move |event, target, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                window_id, event, ..
            } => match event {
                WindowEvent::CloseRequested if host.windows.contains_key(&window_id) => {
                    host.close_window(window_id)
                }
                WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                    host.layout(window_id)
                }
                WindowEvent::Focused(true) if host.windows.contains_key(&window_id) => {
                    host.active = Some(window_id)
                }
                WindowEvent::ThemeChanged(_) => host.apply_preferences(window_id),
                _ => {}
            },
            #[cfg(target_os = "macos")]
            Event::Reopen {
                has_visible_windows: false,
                ..
            } => host.pending.push(Initial::New),
            Event::UserEvent(event) => match event {
                UserEvent::Page(id, body) => host.page_message(id, &body),
                UserEvent::Menu(menu) => host.menu(None, &menu),
                UserEvent::Eval(id, script) => host.eval(id, &script),
                UserEvent::Opened(id, opened, path) => host.attach(id, opened, path, true),
                UserEvent::FolderChanged(id) => host.shell(id, "refresh()"),
                UserEvent::FileChanged(id) => host.check_external(id),
                UserEvent::ExternalState(id, state) => host.external_state(id, state),
                UserEvent::Drop(id, paths, position) => host.drop_files(id, paths, position),
                UserEvent::Snapshot(id) => host.take_snapshot(id),
                UserEvent::SnapshotReady(id) => host.capture_snapshot(id),
                UserEvent::SnapshotTaken => {
                    host.mark("snapshot");
                    host.exit = true;
                }
                UserEvent::PrintLoaded(id) => host.print_loaded(id),
                UserEvent::PrintMessage(id, body) => host.print_message(id, &body),
                UserEvent::PrintPage(id, page) => host.print_page(id, page),
            },
            _ => {}
        }
        // Windows and print surfaces asked for while handling the event need the loop.
        for initial in std::mem::take(&mut host.pending) {
            if let Err(error) = host.create_window(target, initial) {
                eprintln!("window: {error}");
            }
        }
        for request in std::mem::take(&mut host.print_requests) {
            host.start_print(target, request);
        }
        if host.exit {
            *control_flow = ControlFlow::Exit;
        }
    });
}
