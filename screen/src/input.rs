//! Mouse and keyboard input to the Mac, with CGEvent.
//!
//! macOS lets a program post these events only when it has the
//! Accessibility permission (System Settings, Privacy and Security,
//! Accessibility).

use core_graphics::display::CGDisplay;
use core_graphics::event::{
    CGEvent, CGEventField, CGEventFlags, CGEventTapLocation, CGEventType, CGMouseButton, ScrollEventUnit,
};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::CGPoint;
use serde::Deserialize;
use std::sync::Mutex;

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrustedWithOptions(options: *const std::ffi::c_void) -> u8;
    static kAXTrustedCheckOptionPrompt: *const std::ffi::c_void;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFDictionaryCreate(
        allocator: *const std::ffi::c_void,
        keys: *const *const std::ffi::c_void,
        values: *const *const std::ffi::c_void,
        count: isize,
        key_callbacks: *const std::ffi::c_void,
        value_callbacks: *const std::ffi::c_void,
    ) -> *const std::ffi::c_void;
    static kCFBooleanTrue: *const std::ffi::c_void;
    static kCFTypeDictionaryKeyCallBacks: std::ffi::c_void;
    static kCFTypeDictionaryValueCallBacks: std::ffi::c_void;
}

/// Returns whether input is allowed. With `prompt`, macOS shows its dialog
/// and adds this program to the Accessibility list, switched off.
pub fn trusted(prompt: bool) -> bool {
    unsafe {
        if !prompt {
            return AXIsProcessTrustedWithOptions(std::ptr::null()) != 0;
        }
        let keys = [kAXTrustedCheckOptionPrompt];
        let values = [kCFBooleanTrue];
        let dict = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            &kCFTypeDictionaryKeyCallBacks,
            &kCFTypeDictionaryValueCallBacks,
        );
        AXIsProcessTrustedWithOptions(dict) != 0
    }
}

/// A message from the browser.
#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Input {
    /// Move by this many screen points.
    Rel { dx: f64, dy: f64 },
    /// Move to a place, as fractions of the screen (0 to 1).
    Abs { x: f64, y: f64 },
    Down { b: Button },
    Up { b: Button },
    Click { b: Button, #[serde(default = "one")] n: i64 },
    /// Scroll by lines. Positive dy scrolls the content up (shows what is below).
    Scroll { dx: f64, dy: f64 },
    /// A key by name, such as "return" or "c", with modifiers such as "cmd".
    Key { k: String, #[serde(default)] mods: Vec<String> },
    /// Text to type as it is. Works for Korean without the Mac's input method.
    Text { s: String },
    Keyframe,
}

fn one() -> i64 {
    1
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    Left,
    Right,
}

static LEFT_DOWN: Mutex<bool> = Mutex::new(false);

fn source() -> Option<CGEventSource> {
    CGEventSource::new(CGEventSourceStateID::HIDSystemState).ok()
}

/// The pointer position, in global screen points.
pub fn pointer() -> CGPoint {
    source()
        .and_then(|s| CGEvent::new(s).ok())
        .map(|e| e.location())
        .unwrap_or(CGPoint::new(0.0, 0.0))
}

/// The pointer position as fractions of the main display.
pub fn pointer_fraction() -> (f64, f64) {
    let b = CGDisplay::main().bounds();
    let p = pointer();
    ((p.x - b.origin.x) / b.size.width, (p.y - b.origin.y) / b.size.height)
}

fn clamp_to_display(p: CGPoint) -> CGPoint {
    let b = CGDisplay::main().bounds();
    CGPoint::new(
        p.x.clamp(b.origin.x, b.origin.x + b.size.width - 1.0),
        p.y.clamp(b.origin.y, b.origin.y + b.size.height - 1.0),
    )
}

fn mouse(kind: CGEventType, at: CGPoint, button: CGMouseButton, clicks: i64) {
    let Some(src) = source() else { return };
    if let Ok(e) = CGEvent::new_mouse_event(src, kind, at, button) {
        if clicks > 0 {
            e.set_integer_value_field(CGEventField::from(1u32), clicks); // kCGMouseEventClickState
        }
        e.post(CGEventTapLocation::HID);
    }
}

fn move_to(p: CGPoint) {
    let p = clamp_to_display(p);
    let dragging = *LEFT_DOWN.lock().unwrap();
    let kind = if dragging { CGEventType::LeftMouseDragged } else { CGEventType::MouseMoved };
    mouse(kind, p, CGMouseButton::Left, 0);
}

fn press(b: Button, down: bool, clicks: i64) {
    let at = pointer();
    let (kind, button) = match (b, down) {
        (Button::Left, true) => (CGEventType::LeftMouseDown, CGMouseButton::Left),
        (Button::Left, false) => (CGEventType::LeftMouseUp, CGMouseButton::Left),
        (Button::Right, true) => (CGEventType::RightMouseDown, CGMouseButton::Right),
        (Button::Right, false) => (CGEventType::RightMouseUp, CGMouseButton::Right),
    };
    if b == Button::Left {
        *LEFT_DOWN.lock().unwrap() = down;
    }
    mouse(kind, at, button, clicks);
}

/// macOS virtual key codes for the ANSI layout.
fn keycode(name: &str) -> Option<u16> {
    Some(match name {
        "a" => 0, "s" => 1, "d" => 2, "f" => 3, "h" => 4, "g" => 5, "z" => 6, "x" => 7, "c" => 8, "v" => 9,
        "b" => 11, "q" => 12, "w" => 13, "e" => 14, "r" => 15, "y" => 16, "t" => 17,
        "1" => 18, "2" => 19, "3" => 20, "4" => 21, "6" => 22, "5" => 23, "=" => 24, "9" => 25, "7" => 26,
        "-" => 27, "8" => 28, "0" => 29, "]" => 30, "o" => 31, "u" => 32, "[" => 33, "i" => 34, "p" => 35,
        "return" => 36, "l" => 37, "j" => 38, "'" => 39, "k" => 40, ";" => 41, "\\" => 42, "," => 43,
        "/" => 44, "n" => 45, "m" => 46, "." => 47, "tab" => 48, "space" => 49, "`" => 50,
        "backspace" => 51, "escape" => 53, "delete" => 117, "home" => 115, "end" => 119,
        "pageup" => 116, "pagedown" => 121, "left" => 123, "right" => 124, "down" => 125, "up" => 126,
        "f1" => 122, "f2" => 120, "f3" => 99, "f4" => 118, "f5" => 96, "f6" => 97,
        _ => return None,
    })
}

fn flags(mods: &[String]) -> CGEventFlags {
    let mut f = CGEventFlags::CGEventFlagNull;
    for m in mods {
        f |= match m.as_str() {
            "cmd" => CGEventFlags::CGEventFlagCommand,
            "shift" => CGEventFlags::CGEventFlagShift,
            "alt" | "option" => CGEventFlags::CGEventFlagAlternate,
            "ctrl" => CGEventFlags::CGEventFlagControl,
            _ => CGEventFlags::CGEventFlagNull,
        };
    }
    f
}

fn key(name: &str, mods: &[String]) {
    let Some(code) = keycode(name) else { return };
    let f = flags(mods);
    for down in [true, false] {
        let Some(src) = source() else { return };
        if let Ok(e) = CGEvent::new_keyboard_event(src, code, down) {
            e.set_flags(f);
            e.post(CGEventTapLocation::HID);
        }
    }
}

fn text(s: &str) {
    // One event carries up to 20 UTF-16 units; send short pieces.
    let chars: Vec<char> = s.chars().collect();
    for piece in chars.chunks(8) {
        let piece: String = piece.iter().collect();
        for down in [true, false] {
            let Some(src) = source() else { return };
            if let Ok(e) = CGEvent::new_keyboard_event(src, 0, down) {
                e.set_flags(CGEventFlags::CGEventFlagNull);
                e.set_string(&piece);
                e.post(CGEventTapLocation::HID);
            }
        }
    }
}

fn scroll(dx: f64, dy: f64) {
    let Some(src) = source() else { return };
    // CGEvent: positive wheel1 scrolls up. Our dy is the other way round.
    if let Ok(e) = CGEvent::new_scroll_event(src, ScrollEventUnit::LINE, 2, -dy.round() as i32, -dx.round() as i32, 0) {
        e.post(CGEventTapLocation::HID);
    }
}

/// Carries out one input message. Returns true if the pointer moved.
pub fn apply(input: &Input) -> bool {
    match input {
        Input::Rel { dx, dy } => {
            let p = pointer();
            move_to(CGPoint::new(p.x + dx, p.y + dy));
            true
        }
        Input::Abs { x, y } => {
            let b = CGDisplay::main().bounds();
            move_to(CGPoint::new(b.origin.x + x * b.size.width, b.origin.y + y * b.size.height));
            true
        }
        Input::Down { b } => {
            press(*b, true, 1);
            false
        }
        Input::Up { b } => {
            press(*b, false, 1);
            false
        }
        Input::Click { b, n } => {
            // n is the click count: 2 on the second tap of a double click.
            press(*b, true, *n);
            press(*b, false, *n);
            false
        }
        Input::Scroll { dx, dy } => {
            scroll(*dx, *dy);
            false
        }
        Input::Key { k, mods } => {
            key(k, mods);
            false
        }
        Input::Text { s } => {
            text(s);
            false
        }
        Input::Keyframe => false,
    }
}
