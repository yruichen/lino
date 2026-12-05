//! Clicks across a window's tab pages on macOS.
//!
//! Each tab is its own web view, and choosing or opening a tab brings another one to the
//! front. AppKit sends the later clicks of a quick run (the second and third of a triple
//! click) to the view that took the first, even after that view has moved out of sight.
//! So quick repeated presses on New, or on one tab's close button after another, reached
//! the page that was no longer shown and did nothing. A press that lands on a different
//! page from the press before it starts a new run, so it goes where it was aimed.

use std::cell::Cell;
use std::ptr::NonNull;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::NSObjectProtocol;
use objc2::{ClassType, MainThreadMarker};
use objc2_app_kit::{NSEvent, NSEventMask, NSEventType};
use objc2_web_kit::WKWebView;

thread_local! {
    /// The page the last left press went to, and whether that press started a new run.
    static LAST: Cell<(usize, bool)> = const { Cell::new((0, false)) };
}

/// Watches the app's left presses and releases for its lifetime.
pub fn install() {
    let handler = RcBlock::new(|event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: AppKit passes a live event to a local monitor on the main thread.
        let event_ref = unsafe { event.as_ref() };
        match restarted(event_ref) {
            Some(fresh) => Retained::autorelease_ptr(fresh),
            None => event.as_ptr(),
        }
    });
    // SAFETY: the handler returns the event it was given or a new, autoreleased one.
    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(
            NSEventMask::LeftMouseDown | NSEventMask::LeftMouseUp,
            &handler,
        )
    };
    // The monitor stays for as long as the app runs.
    std::mem::forget(monitor);
}

/// The same press counted as the first of a run, when it lands on another page than the
/// press before it; its release follows suit.
fn restarted(event: &NSEvent) -> Option<Retained<NSEvent>> {
    let (last, restarting) = LAST.get();
    if event.r#type() == NSEventType::LeftMouseDown {
        let page = page_under(event);
        let restart = event.clickCount() > 1 && page != last;
        LAST.set((page, restart));
        if !restart {
            return None;
        }
    } else if !restarting {
        return None;
    }
    NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        event.r#type(),
        event.locationInWindow(),
        event.modifierFlags(),
        event.timestamp(),
        event.windowNumber(),
        None,
        event.eventNumber(),
        1,
        event.pressure(),
    )
}

/// The web view under the press, by address; 0 outside any page.
fn page_under(event: &NSEvent) -> usize {
    let Some(mtm) = MainThreadMarker::new() else {
        return 0;
    };
    let Some(content) = event.window(mtm).and_then(|window| window.contentView()) else {
        return 0;
    };
    // Lino's windows draw under the title bar, so window and content coordinates agree.
    let mut view = content.hitTest(event.locationInWindow());
    while let Some(current) = view {
        if current.isKindOfClass(WKWebView::class()) {
            return Retained::as_ptr(&current) as usize;
        }
        // SAFETY: read on the main thread while the view hierarchy is not changing.
        view = unsafe { current.superview() };
    }
    0
}
