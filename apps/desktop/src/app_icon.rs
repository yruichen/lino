//! The app's icon in the macOS Dock while Lino runs: the light one the bundle names, or the
//! dark one beside it, by the choice in Settings. "system" follows the Mac's appearance, not
//! Lino's own, since the Dock is the Mac's.
use objc2::{
    msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject},
};
use objc2_app_kit::NSImage;
use objc2_foundation::{ns_string, NSString};
use std::sync::atomic::{AtomicBool, Ordering};

/// Whether the dark icon is the one in the Dock, so nothing is loaded again without a change.
static DARK: AtomicBool = AtomicBool::new(false);

/// Shows the icon for `choice`: "system", "light" or "dark". Called on the main thread.
pub fn show(choice: &str) {
    let dark = match choice {
        "dark" => true,
        "light" => false,
        _ => system_is_dark(),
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

/// The Mac's appearance. The application's own answers with the theme Lino gave its windows.
fn system_is_dark() -> bool {
    let Some(defaults) = AnyClass::get(c"NSUserDefaults") else {
        return false;
    };
    // SAFETY: reads one string from the shared defaults; it is absent while the Mac is light.
    let style: Option<Retained<NSString>> = unsafe {
        let shared: *mut AnyObject = msg_send![defaults, standardUserDefaults];
        msg_send![shared, stringForKey: ns_string!("AppleInterfaceStyle")]
    };
    style.is_some_and(|style| style.to_string() == "Dark")
}
