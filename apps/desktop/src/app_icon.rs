//! The app's icon in the macOS Dock while Lino runs: the light one the bundle names, or the
//! dark one beside it, by the choice in Settings. "system" follows the Mac's icon style
//! (System Settings ▸ Appearance ▸ Icon & widget style), and its light or dark appearance
//! where no style was ever chosen. Both are watched, so the Dock changes with the Mac
//! while Lino is in the background, not the next time a window gets the focus.
use objc2::{
    define_class, msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject},
    AnyThread, DefinedClass,
};
use objc2_app_kit::NSImage;
use objc2_foundation::{ns_string, NSObject, NSString};
use std::{
    ffi::c_void,
    sync::atomic::{AtomicBool, Ordering},
};

/// Whether the dark icon is the one in the Dock, so nothing is loaded again without a change.
static DARK: AtomicBool = AtomicBool::new(false);

/// Shows the icon for `choice`: "system", "light" or "dark". Called on the main thread.
pub fn show(choice: &str) {
    let dark = match choice {
        "dark" => true,
        "light" => false,
        _ => dark_for(
            setting(icon_style_key()).as_deref(),
            setting(appearance_key()).as_deref(),
        ),
    };
    if DARK.load(Ordering::Relaxed) == dark {
        return;
    }
    // Without the image, as in a build run outside its bundle, the icon stays as it is.
    let image = match dark {
        true => match NSImage::imageNamed(ns_string!("AppIconDark")) {
            Some(image) => Some(image),
            None => return,
        },
        // None brings back the bundle's own.
        false => None,
    };
    let Some(application) = AnyClass::get(c"NSApplication") else {
        return;
    };
    // SAFETY: plain messages to the shared application on the main thread; the image is
    // retained by the application, and nil is a documented value.
    unsafe {
        let app: *mut AnyObject = msg_send![application, sharedApplication];
        let _: () = msg_send![app, setApplicationIconImage: image.as_deref()];
    }
    DARK.store(dark, Ordering::Relaxed);
}

/// The Mac's icon style, such as "RegularDark", "TintedLight" or "ClearAutomatic". Absent
/// on a Mac where none was chosen, and before macOS 26.
fn icon_style_key() -> &'static NSString {
    ns_string!("AppleIconAppearanceTheme")
}

/// "Dark" while the Mac is dark, absent while it is light. The application's own appearance
/// answers with the theme Lino gave its windows instead.
fn appearance_key() -> &'static NSString {
    ns_string!("AppleInterfaceStyle")
}

/// Whether the Mac shows dark icons. A style that says light or dark holds whatever the
/// appearance; an automatic one, or none, goes with it.
fn dark_for(icon_style: Option<&str>, appearance: Option<&str>) -> bool {
    match icon_style {
        Some(style) if style.ends_with("Dark") => true,
        Some(style) if style.ends_with("Light") => false,
        _ => appearance == Some("Dark"),
    }
}

fn shared_defaults() -> Option<*mut AnyObject> {
    let defaults = AnyClass::get(c"NSUserDefaults")?;
    // SAFETY: returns the process's shared defaults, which live as long as it does.
    Some(unsafe { msg_send![defaults, standardUserDefaults] })
}

fn setting(key: &NSString) -> Option<String> {
    let shared = shared_defaults()?;
    // SAFETY: reads one string from the shared defaults; nil when it is absent.
    let value: Option<Retained<NSString>> = unsafe { msg_send![shared, stringForKey: key] };
    value.map(|value| value.to_string())
}

struct Watcher {
    changed: Box<dyn Fn()>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and the class adds no Drop.
    #[unsafe(super(NSObject))]
    #[ivars = Watcher]
    struct IconSettings;

    impl IconSettings {
        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn observe(
            &self,
            _key: Option<&NSString>,
            _object: Option<&AnyObject>,
            _change: Option<&AnyObject>,
            _context: *mut c_void,
        ) {
            (self.ivars().changed)();
        }
    }
);

/// Calls `changed` whenever the Mac's icon style or appearance changes, for as long as the
/// app runs. The system tells an app's defaults of changes made in System Settings.
pub fn watch(changed: impl Fn() + 'static) {
    let Some(shared) = shared_defaults() else {
        return;
    };
    let watcher = IconSettings::alloc().set_ivars(Watcher {
        changed: Box::new(changed),
    });
    // SAFETY: `init` is NSObject's; the observer is leaked, so it outlives its registration.
    unsafe {
        let watcher: Retained<IconSettings> = msg_send![super(watcher), init];
        let watcher = Retained::into_raw(watcher);
        for key in [icon_style_key(), appearance_key()] {
            let _: () = msg_send![
                shared,
                addObserver: watcher,
                forKeyPath: key,
                options: 0usize,
                context: std::ptr::null_mut::<c_void>(),
            ];
        }
    }
}

#[cfg(test)]
mod tests {
    use super::dark_for;

    #[test]
    fn the_icon_follows_the_macs_icon_style_then_its_appearance() {
        // Dark, tinted and clear icons each come in light, dark and automatic.
        for style in ["RegularDark", "TintedDark", "ClearDark"] {
            assert!(dark_for(Some(style), None), "{style} on a light Mac");
        }
        for style in ["RegularLight", "TintedLight", "ClearLight"] {
            assert!(
                !dark_for(Some(style), Some("Dark")),
                "{style} on a dark Mac"
            );
        }
        for style in [Some("RegularAutomatic"), Some("TintedAutomatic"), None] {
            assert!(dark_for(style, Some("Dark")));
            assert!(!dark_for(style, None));
        }
    }
}
