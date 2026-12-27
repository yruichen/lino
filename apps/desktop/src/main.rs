//! Cross-platform Lino shell. Each window holds tabs; each tab is one page (sidebar, title
//! bar and tab strip, editor, status line, Quick Open and Settings) over the shared Rust
//! runtime in this process.
//! Document rules stay in the runtime and the editor; the host owns windows, menus,
//! dialogs, files and message routing.
#[cfg(target_os = "macos")]
mod app_icon;
mod assets;
mod bibliography;
mod documents;
mod export;
mod files;
mod host;
mod i18n;
mod latex;
mod library;
mod library_tab;
mod menus;
#[cfg(target_os = "macos")]
mod page_clicks;
mod papers;
mod pictures;
mod print;
mod projects;
mod reading;
mod resources;
#[cfg(target_os = "macos")]
mod snapshot;
mod theme;
mod updates;
mod verification;
mod welcome;

#[cfg(target_os = "macos")]
use host::Placement;
use host::{Host, Options, TabId};
use lino_runtime::DocumentRuntime;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::Arc,
    sync::Mutex,
    time::Instant,
};
use tao::{
    event::{Event, StartCause, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowId,
};

pub enum UserEvent {
    Page(TabId, String),
    Menu(String),
    Eval(TabId, String),
    /// A resource request that ran off the window thread: its id, payload and answer.
    Asset(TabId, String, String, Result<Option<String>, String>),
    Opened(TabId, Result<String, String>, Option<PathBuf>),
    /// The window's folder changed on disk.
    FolderChanged(WindowId),
    /// A file operation from the sidebar ended: the item's name, then the file to open
    /// (a new file) or why it failed.
    EntryChanged(
        TabId,
        String,
        Result<Option<PathBuf>, lino_protocol::WireError>,
    ),
    /// macOS finished making Lino the app that opens Markdown files, or failed to.
    DefaultApp(TabId, Result<(), String>),
    /// Time to load the window's next spare page.
    Spare(WindowId),
    /// A chosen tab did not report drawing in time; show it anyway.
    TabPainted(TabId),
    /// A new window's first tab did not report drawing in time; show the window anyway.
    Reveal(WindowId),
    /// The Mac's icon style or its appearance changed.
    #[cfg(target_os = "macos")]
    IconStyle,
    /// A LaTeX compile of a main file ended, whether it succeeded, failed or was cancelled.
    Compiled(PathBuf, Arc<lino_runtime::CompileJob>),
    /// A reading tab's PDF was read, or why it could not be.
    Reading(TabId, Result<lino_protocol::OpenedReading, String>, PathBuf),
    /// A tab's picture was read, or why it could not be; the number tells the latest read.
    Picture(TabId, u64, Result<pictures::PictureRead, String>),
    /// The file a tab shows as a picture changed on disk.
    PictureChanged(TabId),
    /// Work on the literature library that a tab asked for ended.
    Library(TabId, library::LibraryNews),
    /// The library as its Papers tabs list it.
    PapersListed(String),
    /// A tab's LaTeX project was read; the number tells the latest read.
    Project(TabId, u64, Result<Box<lino_runtime::LatexProject>, String>),
    FileChanged(TabId),
    ExternalState(TabId, String),
    Drop(TabId, Vec<PathBuf>, (i32, i32)),
    Snapshot(TabId),
    SnapshotReady(TabId),
    SnapshotTaken,
    PrintLoaded(WindowId),
    PrintMessage(WindowId, String),
    PrintPage(WindowId, Result<Vec<u8>, String>),
    /// An update check or download, by task number, reported progress or ended.
    Update(u64, updates::UpdateEvent),
}

/// Where the app keeps settings, drafts and folders, in the platform's data and cache
/// folders. Only the released app (built with `LINO_RELEASE` by `desktop:package`) uses
/// `Lino Desktop`; every other build keeps its own, so trying a change never touches the
/// installed app's data.
const DATA_FOLDER: &str = match option_env!("LINO_RELEASE") {
    Some(_) => "Lino Desktop",
    None => "Lino Dev",
};

/// The sidebar a launch starts with: its width and whether it shows, on the folder's
/// page, where the open document's project is. The Library, Find in Folder and the other
/// pages are for the moment; the windows and tabs opened while Lino runs keep them. (The
/// Outline page moved to the inspector, so it still says to show that.)
fn fresh_launch(mut presentation: serde_json::Value) -> serde_json::Value {
    if let Some(fields) = presentation.as_object_mut() {
        if fields.get("page").and_then(|page| page.as_str()) != Some("outline") {
            fields.remove("page");
        }
    }
    presentation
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
    // `lino-desktop [--data-dir DIR] [--snapshot PNG [--show COMMAND]] [--verify] [--foreground] [FILE…]`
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
        .or_else(|| dirs::data_dir().map(|dir| dir.join(DATA_FOLDER)))
        .unwrap_or_else(|| PathBuf::from(".lino-desktop"));
    std::fs::create_dir_all(&data)?;
    let runtime = Arc::new(DocumentRuntime::default());
    // LaTeX build files are a cache: kept with the data of an isolated run, else in the
    // platform's cache folder, where clearing them only costs the next compile time.
    runtime.configure_build_cache(match option(&arguments, "--data-dir") {
        Some(_) => data.join("LaTeX Builds"),
        None => dirs::cache_dir()
            .map(|dir| dir.join(DATA_FOLDER).join("LaTeX Builds"))
            .unwrap_or_else(|| data.join("LaTeX Builds")),
    });
    let preferences = runtime
        .configure_preferences(&data.join("settings.json"), None, None)
        .map_err(|error| error.message)?;
    runtime
        .configure_recovery(&data.join("Recovery"))
        .map_err(|error| error.message)?;
    // Earlier saves of each document; without them Lino still works, so a failure is not fatal.
    let _ = runtime.configure_history(&data.join("History"));
    runtime
        .configure_navigation(&data.join("navigation.json"), vec![])
        .map_err(|error| error.message)?;
    let isolated = option(&arguments, "--data-dir").is_some();
    runtime.configure_literature(
        &data.join("literature.json"),
        library::usual_library(isolated.then_some(data.as_path())),
    );
    let presentation = std::fs::read(data.join("window.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .map(fresh_launch)
        .unwrap_or_default();

    let verifying = arguments.iter().any(|argument| argument == "--verify");
    let snapshot = option(&arguments, "--snapshot");
    let background = (verifying || snapshot.is_some())
        && !arguments.iter().any(|argument| argument == "--foreground");
    if verifying || snapshot.is_some() {
        verification::watch_launch(verifying);
    }
    #[allow(unused_mut)]
    let mut event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    // A test run keeps out of the way: no Dock icon or menu bar, and it never takes the
    // active app's place.
    #[cfg(target_os = "macos")]
    if background {
        use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
        event_loop.set_activation_policy(ActivationPolicy::Accessory);
        event_loop.set_activate_ignoring_other_apps(false);
    }
    let proxy = event_loop.create_proxy();
    let menus = menus::build(
        preferences.values.interface_density == "compact",
        preferences.values.show_word_count,
        &host::locale(&preferences.values),
    )?;
    if let Ok(navigation) = runtime.navigation() {
        menus.set_recent(&navigation.recent);
    }
    #[cfg(target_os = "macos")]
    menus.bar.init_for_nsapp();
    #[cfg(target_os = "macos")]
    page_clicks::install();
    #[cfg(target_os = "macos")]
    {
        let proxy = proxy.clone();
        app_icon::watch(move || {
            let _ = proxy.send_event(UserEvent::IconStyle);
        });
    }
    let menu_proxy = Mutex::new(proxy.clone());
    muda::MenuEvent::set_event_handler(Some(Arc::new(move |event: muda::MenuEvent| {
        if let Ok(proxy) = menu_proxy.lock() {
            let _ = proxy.send_event(UserEvent::Menu(event.id.0));
        }
    })));

    let verify_latex = files
        .first()
        .is_some_and(|file| file.extension().is_some_and(|extension| extension == "tex"));
    let verify_project = verifying
        && verify_latex
        && files.first().is_some_and(|file| {
            std::fs::read_to_string(file).is_ok_and(|text| !text.contains("\\documentclass"))
        });
    let verify_bibliography = files
        .first()
        .is_some_and(|file| file.extension().is_some_and(|extension| extension == "bib"));
    let verify_reading = files
        .first()
        .is_some_and(|file| lino_runtime::reading::readable(file));
    // A downloaded update waits with the caches: clearing it only costs downloading again.
    let update_folder = match option(&arguments, "--data-dir") {
        Some(_) => data.join("Updates"),
        None => dirs::cache_dir()
            .map(|dir| dir.join(DATA_FOLDER).join("Updates"))
            .unwrap_or_else(|| data.join("Updates")),
    };
    let updates = updates::Updates::new(
        &data,
        update_folder,
        &preferences.values,
        !verifying && snapshot.is_none(),
    );
    let mut host = Host {
        runtime,
        proxy,
        menus,
        preferences,
        frames: HashMap::new(),
        tabs: HashMap::new(),
        next_tab: 0,
        active: None,
        latex_recent: None,
        closing: HashSet::new(),
        data,
        presentation,
        options: Options {
            started,
            timing: std::env::var_os("LINO_TIMING").is_some(),
            show: option(&arguments, "--show").map(|value| value.to_string_lossy().into_owned()),
            snapshot,
            verify: verifying,
            verifying,
            verify_latex,
            verify_project,
            verify_bibliography,
            verify_reading,
            background,
            isolated,
        },
        pending: Vec::new(),
        launched: false,
        prints: HashMap::new(),
        pdfs: Default::default(),
        builds: HashMap::new(),
        next_build: 0,
        arrival: None,
        review_arrival: None,
        print_requests: Vec::new(),
        reading_writes: Default::default(),
        next_reading_write: 0,
        paper_lists: Default::default(),
        reading_jumps: HashMap::new(),
        notes_hidden: HashSet::new(),
        notes_attaching: HashSet::new(),
        quitting: false,
        exit: false,
        updates,
    };
    // What opens is decided once launching ends: macOS hands over files opened from Finder
    // before then.
    let mut launch_files = Some(files);

    event_loop.run(move |event, target, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::NewEvents(StartCause::Init) => {
                host.launch(launch_files.take().unwrap_or_default())
            }
            Event::Opened { urls } => {
                for path in urls.iter().filter_map(|url| url.to_file_path().ok()) {
                    if host.launched {
                        host.open_chosen(None, path);
                    } else {
                        host.open_at_launch(path);
                    }
                }
            }
            Event::WindowEvent {
                window_id, event, ..
            } => match event {
                WindowEvent::CloseRequested if host.frames.contains_key(&window_id) => {
                    host.close_frame(window_id)
                }
                WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                    host.layout(window_id)
                }
                WindowEvent::Focused(true) => {
                    if let Some(frame) = host.frames.get(&window_id) {
                        host.active = Some(frame.active);
                        host.fit_menus();
                        host.check_for_updates_if_due();
                    }
                }
                WindowEvent::ThemeChanged(_) => {
                    for page in host
                        .frames
                        .get(&window_id)
                        .map(|frame| frame.pages())
                        .unwrap_or_default()
                    {
                        host.follow_system_theme(page);
                    }
                }
                _ => {}
            },
            #[cfg(target_os = "macos")]
            Event::Reopen {
                has_visible_windows: false,
                ..
            } => host.pending.push((Placement::Window, host.empty_start())),
            Event::UserEvent(event) => match event {
                UserEvent::Page(id, body) => host.page_message(id, &body),
                UserEvent::Menu(menu) => host.menu(None, &menu),
                UserEvent::Eval(id, script) => host.eval(id, &script),
                UserEvent::Asset(id, request, payload, result) => {
                    host.answer_asset(id, &request, &payload, result)
                }
                UserEvent::Opened(id, opened, path) => host.attach(id, opened, path, true),
                UserEvent::FolderChanged(frame) => host.folder_changed(frame),
                UserEvent::EntryChanged(id, name, result) => host.entry_changed(id, &name, result),
                UserEvent::DefaultApp(id, result) => host.default_app_changed(id, result),
                UserEvent::Spare(frame) => host.prepare_spare(frame),
                UserEvent::TabPainted(id) => host.tab_painted(id),
                UserEvent::Reveal(frame) => host.reveal(frame),
                #[cfg(target_os = "macos")]
                UserEvent::IconStyle => app_icon::show(&host.preferences.values.app_icon),
                UserEvent::Compiled(main, job) => host.compiled(main, job),
                UserEvent::Project(id, read, project) => host.project_read(id, read, project),
                UserEvent::Reading(id, opened, path) => host.reading_loaded(id, opened, path),
                UserEvent::Picture(id, read, picture) => host.picture_read(id, read, picture),
                UserEvent::PictureChanged(id) => host.read_picture(id),
                UserEvent::Library(id, news) => host.library_news(id, news),
                UserEvent::PapersListed(list) => host.papers_listed(&list),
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
                UserEvent::Update(generation, event) => host.update_event(generation, event),
            },
            _ => {}
        }
        if !host.launched {
            return;
        }
        // Documents, windows and print surfaces asked for while handling the event need the loop.
        for (placement, initial) in std::mem::take(&mut host.pending) {
            if let Err(error) = host.place(target, placement, initial) {
                eprintln!("window: {error}");
            }
        }
        for request in std::mem::take(&mut host.print_requests) {
            host.start_print(target, request);
        }
        if host.exit {
            host.finish_updates();
            *control_flow = ControlFlow::Exit;
        }
    });
}
