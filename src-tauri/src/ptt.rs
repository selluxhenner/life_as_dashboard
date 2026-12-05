// Hold to talk. A global key (Ctrl+Alt+L, or a free fallback) is held to speak to Lina from any program.
// Holding shows a small frameless strip, the window `ptt`, at the bottom centre of the screen it is on; the page
// in it (ptt.html) records and sends. The strip never takes focus (focusable(false), never `set_focus`), and the
// main window is never shown, unminimized or focused by the key: `Hold` has no path that produces `ShowMain`.
// Only the page can ask for the main window, with `ptt_show_main` (a button the user clicks).
// The key logic (`Hold`) is plain Rust without Tauri types, so the tests run without a window.
use std::process::Command;
use std::sync::OnceLock;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};

pub const MIN_HOLD_MS: u64 = 250;

const OVERLAY_W: f64 = 360.0;
const OVERLAY_H: f64 = 96.0;
const OVERLAY_MARGIN: f64 = 48.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    Down,
    Up,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    ShowOverlay,
    HideOverlay,
    Emit(&'static str),
    // Never produced by `Hold`; kept so `apply` has one place that shows the main window.
    #[allow(dead_code)]
    ShowMain,
}

/// The state of the key: when it went down, if it is held.
#[derive(Default)]
pub struct Hold {
    down_at: Option<u64>,
}

impl Hold {
    pub const fn new() -> Self {
        Hold { down_at: None }
    }

    pub fn on_key(&mut self, key: Key, now_ms: u64) -> Vec<Effect> {
        match (key, self.down_at) {
            (Key::Down, None) => {
                self.down_at = Some(now_ms);
                vec![Effect::ShowOverlay, Effect::Emit("ptt://down")]
            }
            // Key repeat while held.
            (Key::Down, Some(_)) => vec![],
            (Key::Up, Some(t)) => {
                self.down_at = None;
                if now_ms.saturating_sub(t) >= MIN_HOLD_MS {
                    vec![Effect::Emit("ptt://up")]
                } else {
                    vec![Effect::Emit("ptt://cancel"), Effect::HideOverlay]
                }
            }
            // A release without a press.
            (Key::Up, None) => vec![],
        }
    }
}

/// Bottom centre of the monitor the strip is on, 48 logical pixels above the edge.
fn place_overlay(app: &AppHandle) {
    let Some(w) = app.get_webview_window("ptt") else { return };
    let monitor = w.current_monitor().ok().flatten().or_else(|| w.primary_monitor().ok().flatten());
    let Some(m) = monitor else { return };
    let scale = m.scale_factor();
    let size = m.size();
    let pos = m.position();
    let x = pos.x as f64 + (size.width as f64 - OVERLAY_W * scale) / 2.0;
    let y = pos.y as f64 + size.height as f64 - (OVERLAY_H + OVERLAY_MARGIN) * scale;
    let _ = w.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

pub fn apply(app: &AppHandle, effects: &[Effect]) {
    for e in effects {
        match e {
            Effect::ShowOverlay => {
                place_overlay(app);
                if let Some(w) = app.get_webview_window("ptt") {
                    let _ = w.show();
                }
            }
            Effect::HideOverlay => {
                if let Some(w) = app.get_webview_window("ptt") {
                    let _ = w.hide();
                }
            }
            Effect::Emit(name) => {
                let _ = app.emit_to("ptt", name, ());
            }
            Effect::ShowMain => crate::show(app),
        }
    }
}

pub fn create_overlay(app: &AppHandle) -> tauri::Result<()> {
    let b = WebviewWindowBuilder::new(app, "ptt", WebviewUrl::App("ptt.html".into()))
        .title("Lina")
        .inner_size(OVERLAY_W, OVERLAY_H)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focusable(false)
        .focused(false)
        .visible(false)
        .visible_on_all_workspaces(true);
    b.build()?;
    Ok(())
}

pub const KEYS: [(&str, Modifiers, Code); 3] = [
    ("Ctrl+Alt+L", Modifiers::CONTROL.union(Modifiers::ALT), Code::KeyL),
    (
        "Ctrl+Shift+Alt+L",
        Modifiers::CONTROL.union(Modifiers::SHIFT).union(Modifiers::ALT),
        Code::KeyL,
    ),
    ("Ctrl+Alt+K", Modifiers::CONTROL.union(Modifiers::ALT), Code::KeyK),
];

pub fn shortcut(i: usize) -> Shortcut {
    let (_, m, c) = KEYS[i];
    Shortcut::new(Some(m), c)
}

static KEY_NAME: OnceLock<&'static str> = OnceLock::new();

pub fn set_key(name: &'static str) {
    let _ = KEY_NAME.set(name);
}

// ---- this computer (D19) ----

pub fn os_name(os: &str) -> &'static str {
    match os {
        "macos" => "macos",
        "windows" => "windows",
        _ => "linux",
    }
}

/// Trimmed first line; only [A-Za-z0-9.-], 1 to 253 characters; otherwise None.
pub fn clean_host(raw: &str) -> Option<String> {
    let line = raw.trim().lines().next()?.trim();
    if line.is_empty() || line.chars().count() > 253 {
        return None;
    }
    if line.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
        Some(line.to_string())
    } else {
        None
    }
}

fn hostname() -> Option<String> {
    if cfg!(windows) {
        return std::env::var("COMPUTERNAME").ok().and_then(|v| clean_host(&v));
    }
    let out = Command::new("hostname").output().ok()?;
    clean_host(&String::from_utf8_lossy(&out.stdout))
}

#[derive(serde::Serialize)]
pub struct Computer {
    hostname: String,
    os: &'static str,
}

#[tauri::command]
pub fn this_computer() -> Result<Computer, String> {
    let hostname = hostname().ok_or_else(|| "no hostname".to_string())?;
    Ok(Computer { hostname, os: os_name(std::env::consts::OS) })
}

// ---- commands called by the strip ----

#[tauri::command]
pub fn ptt_hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window("ptt") {
        let _ = w.hide();
    }
}

fn good_page(page: &str) -> bool {
    let mut it = page.chars();
    let Some(first) = it.next() else { return false };
    if !first.is_ascii_lowercase() {
        return false;
    }
    let mut n = 1;
    for c in it {
        n += 1;
        if n > 31 || !(c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
            return false;
        }
    }
    true
}

#[tauri::command]
pub fn ptt_show_main(app: AppHandle, page: String) -> Result<(), String> {
    if !good_page(&page) {
        return Err("bad page".into());
    }
    crate::show(&app);
    let _ = app.emit_to("main", "ptt://page", page);
    Ok(())
}

#[tauri::command]
pub fn ptt_key() -> String {
    KEY_NAME.get().copied().unwrap_or("none").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hold_press_starts_and_release_sends() {
        let mut h = Hold::default();
        assert_eq!(h.on_key(Key::Down, 0), vec![Effect::ShowOverlay, Effect::Emit("ptt://down")]);
        assert_eq!(h.on_key(Key::Up, 600), vec![Effect::Emit("ptt://up")]);
        assert_eq!(h.on_key(Key::Down, 1000), vec![Effect::ShowOverlay, Effect::Emit("ptt://down")]);
    }

    #[test]
    fn hold_short_tap_cancels() {
        let mut h = Hold::default();
        h.on_key(Key::Down, 0);
        assert_eq!(h.on_key(Key::Up, 249), vec![Effect::Emit("ptt://cancel"), Effect::HideOverlay]);
        h.on_key(Key::Down, 1000);
        assert_eq!(h.on_key(Key::Up, 1250), vec![Effect::Emit("ptt://up")]);
    }

    #[test]
    fn hold_ignores_repeat_and_stray_release() {
        let mut h = Hold::default();
        assert!(!h.on_key(Key::Down, 0).is_empty());
        assert!(h.on_key(Key::Down, 30).is_empty());
        assert!(h.on_key(Key::Down, 60).is_empty());
        let mut h = Hold::default();
        assert!(h.on_key(Key::Up, 0).is_empty());
        h.on_key(Key::Down, 0);
        assert!(!h.on_key(Key::Up, 500).is_empty());
        assert!(h.on_key(Key::Up, 600).is_empty());
    }

    #[test]
    fn hold_never_brings_the_main_window() {
        fn walk(seq: &mut Vec<Key>, h_len: usize) {
            let mut h = Hold::default();
            for (i, k) in seq.iter().enumerate() {
                for e in h.on_key(*k, i as u64 * 100) {
                    assert_ne!(e, Effect::ShowMain);
                    if let Effect::Emit(n) = e {
                        assert!(["ptt://down", "ptt://up", "ptt://cancel"].contains(&n));
                    }
                }
            }
            if seq.len() < h_len {
                for k in [Key::Down, Key::Up] {
                    seq.push(k);
                    walk(seq, h_len);
                    seq.pop();
                }
            }
        }
        walk(&mut Vec::new(), 6);
    }

    #[test]
    fn computer_os_names() {
        assert_eq!(os_name("macos"), "macos");
        assert_eq!(os_name("windows"), "windows");
        assert_eq!(os_name("linux"), "linux");
        assert_eq!(os_name("freebsd"), "linux");
        assert_eq!(os_name(""), "linux");
    }

    #[test]
    fn computer_clean_host() {
        assert_eq!(clean_host("  Kevins-Box.local\n").as_deref(), Some("Kevins-Box.local"));
        assert_eq!(clean_host("a\nb").as_deref(), Some("a"));
        for bad in ["", "   ", "bad name", "x;rm"] {
            assert_eq!(clean_host(bad), None);
        }
        assert_eq!(clean_host(&"a".repeat(254)), None);
        assert_eq!(clean_host(&"a".repeat(253)).map(|s| s.len()), Some(253));
    }
}
