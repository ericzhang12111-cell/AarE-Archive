use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Manager, PhysicalPosition, PhysicalSize, WindowEvent};

pub const MIN_WINDOW_WIDTH: u32 = 1024;
pub const MIN_WINDOW_HEIGHT: u32 = 680;
pub const DEFAULT_WINDOW_WIDTH: u32 = 1280;
pub const DEFAULT_WINDOW_HEIGHT: u32 = 820;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedWindowGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

impl Default for SavedWindowGeometry {
    fn default() -> Self {
        Self {
            x: 80,
            y: 80,
            width: DEFAULT_WINDOW_WIDTH,
            height: DEFAULT_WINDOW_HEIGHT,
            maximized: false,
        }
    }
}

impl SavedWindowGeometry {
    pub fn to_kv(&self) -> String {
        format!(
            "x={}\ny={}\nwidth={}\nheight={}\nmaximized={}\n",
            self.x, self.y, self.width, self.height, self.maximized
        )
    }

    pub fn from_kv(raw: &str) -> Option<Self> {
        let mut x: Option<i32> = None;
        let mut y: Option<i32> = None;
        let mut width: Option<u32> = None;
        let mut height: Option<u32> = None;
        let mut maximized = false;
        for line in raw.lines() {
            let Some((k, v)) = line.split_once('=') else {
                continue;
            };
            let v = v.trim();
            match k.trim() {
                "x" => x = v.parse().ok(),
                "y" => y = v.parse().ok(),
                "width" => width = v.parse().ok(),
                "height" => height = v.parse().ok(),
                "maximized" => maximized = matches!(v, "true" | "1"),
                _ => {}
            }
        }
        Some(Self {
            x: x?,
            y: y?,
            width: width?,
            height: height?,
            maximized,
        })
    }
}

pub struct WindowPersistenceState {
    file_path: Option<PathBuf>,
    geometry: Mutex<SavedWindowGeometry>,
    revealed: AtomicBool,
}

impl WindowPersistenceState {
    pub fn new(file_path: Option<PathBuf>, initial: SavedWindowGeometry) -> Self {
        Self {
            file_path,
            geometry: Mutex::new(initial),
            revealed: AtomicBool::new(false),
        }
    }

    pub fn mark_revealed(&self) -> bool {
        !self.revealed.swap(true, Ordering::SeqCst)
    }

    pub fn is_revealed(&self) -> bool {
        self.revealed.load(Ordering::SeqCst)
    }

    pub fn update_bounds(&self, x: Option<i32>, y: Option<i32>, width: Option<u32>, height: Option<u32>, maximized: Option<bool>) {
        if let Ok(mut guard) = self.geometry.lock() {
            if let Some(m) = maximized {
                guard.maximized = m;
            }
            if !guard.maximized {
                if let Some(nx) = x {
                    guard.x = nx;
                }
                if let Some(ny) = y {
                    guard.y = ny;
                }
                if let Some(nw) = width {
                    if nw >= MIN_WINDOW_WIDTH {
                        guard.width = nw;
                    }
                }
                if let Some(nh) = height {
                    if nh >= MIN_WINDOW_HEIGHT {
                        guard.height = nh;
                    }
                }
            }
        }
    }

    pub fn persist(&self) {
        let Some(ref path) = self.file_path else {
            return;
        };
        let snapshot = match self.geometry.lock() {
            Ok(guard) => guard.clone(),
            Err(_) => return,
        };
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(path, snapshot.to_kv());
    }
}

/// Ensures restored window bounds stay at least minimum size and visible on a connected monitor.
/// Each monitor rect is `(x, y, width, height)` in physical pixels.
pub fn sanitize_geometry(
    saved: &SavedWindowGeometry,
    monitors: &[(i32, i32, u32, u32)],
) -> SavedWindowGeometry {
    let width = saved.width.max(MIN_WINDOW_WIDTH);
    let height = saved.height.max(MIN_WINDOW_HEIGHT);
    if monitors.is_empty() {
        return SavedWindowGeometry {
            x: saved.x,
            y: saved.y,
            width,
            height,
            maximized: saved.maximized,
        };
    }

    // Require at least an 80x40 strip of the window's upper area to lie inside some connected monitor.
    let anchor_x0 = saved.x + 40;
    let anchor_y0 = saved.y + 8;
    let anchor_x1 = saved.x + (width as i32).min(120);
    let anchor_y1 = saved.y + 48;

    let visible_on_any = monitors.iter().any(|&(mx, my, mw, mh)| {
        let mx1 = mx + mw as i32;
        let my1 = my + mh as i32;
        anchor_x1 > mx && anchor_x0 < mx1 && anchor_y1 > my && anchor_y0 < my1
    });

    if visible_on_any {
        return SavedWindowGeometry {
            x: saved.x,
            y: saved.y,
            width,
            height,
            maximized: saved.maximized,
        };
    }

    // Fallback: center on primary monitor (first entry).
    let (px, py, pw, ph) = monitors[0];
    let safe_w = width.min(pw.max(MIN_WINDOW_WIDTH));
    let safe_h = height.min(ph.max(MIN_WINDOW_HEIGHT));
    let cx = px + ((pw as i32 - safe_w as i32).max(0)) / 2;
    let cy = py + ((ph as i32 - safe_h as i32).max(0)) / 2;
    SavedWindowGeometry {
        x: cx,
        y: cy,
        width: safe_w,
        height: safe_h,
        maximized: saved.maximized,
    }
}

pub fn load_geometry(path: &PathBuf) -> Option<SavedWindowGeometry> {
    let raw = fs::read_to_string(path).ok()?;
    SavedWindowGeometry::from_kv(&raw)
}

fn reveal_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(st) = app.try_state::<WindowPersistenceState>() {
        st.mark_revealed();
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[tauri::command]
pub fn app_window_ready<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    reveal_window(&app);
}

pub const DEFAULT_WINDOW_TITLE: &str = "AarE Archive";
pub const MAX_WINDOW_TITLE_CHARS: usize = 140;

/// Strips ASCII control characters, collapses whitespace, and caps length for safe OS window titles.
pub fn sanitize_window_title(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(MAX_WINDOW_TITLE_CHARS + 4));
    let mut prev_space = true;
    for ch in raw.chars() {
        let normalized = if ch.is_ascii_control() || ch.is_whitespace() {
            ' '
        } else {
            ch
        };
        if normalized == ' ' {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(normalized);
            prev_space = false;
        }
    }
    let trimmed = out.trim();
    if trimmed.is_empty() {
        return DEFAULT_WINDOW_TITLE.to_string();
    }
    if trimmed.chars().count() > MAX_WINDOW_TITLE_CHARS {
        let mut clipped: String = trimmed.chars().take(MAX_WINDOW_TITLE_CHARS - 1).collect();
        clipped.push('…');
        clipped
    } else {
        trimmed.to_string()
    }
}

#[tauri::command]
pub fn app_set_window_title<R: tauri::Runtime>(app: tauri::AppHandle<R>, title: String) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_title(&sanitize_window_title(&title));
    }
}

pub fn setup<R: tauri::Runtime>(app: &mut tauri::App<R>) {
    let state_path = app
        .path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("window-state.cfg"));
    let loaded = state_path.as_ref().and_then(load_geometry);

    let mut applied = loaded.clone().unwrap_or_default();
    if let Some(win) = app.get_webview_window("main") {
        if let Some(saved) = loaded {
            let mut monitor_rects: Vec<(i32, i32, u32, u32)> = Vec::new();
            if let Ok(monitors) = win.available_monitors() {
                for m in monitors {
                    let pos = m.position();
                    let sz = m.size();
                    monitor_rects.push((pos.x, pos.y, sz.width, sz.height));
                }
            }
            let clean = sanitize_geometry(&saved, &monitor_rects);
            let _ = win.set_size(PhysicalSize::new(clean.width, clean.height));
            let _ = win.set_position(PhysicalPosition::new(clean.x, clean.y));
            if clean.maximized {
                let _ = win.maximize();
            }
            applied = clean;
        }
    }

    app.manage(WindowPersistenceState::new(state_path, applied));

    // Watchdog guarantees window never stays hidden if frontend fails to invoke app_window_ready.
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1200));
        let needs_show = handle
            .try_state::<WindowPersistenceState>()
            .map(|st| !st.is_revealed())
            .unwrap_or(true);
        if needs_show {
            reveal_window(&handle);
        }
    });
}

pub fn install<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.on_window_event(|window, event| {
        if window.label() != "main" {
            return;
        }
        let Some(st) = window.app_handle().try_state::<WindowPersistenceState>() else {
            return;
        };
        match event {
            WindowEvent::Moved(pos) => {
                let maximized = window.is_maximized().ok();
                let minimized = window.is_minimized().unwrap_or(false);
                if !minimized {
                    st.update_bounds(Some(pos.x), Some(pos.y), None, None, maximized);
                }
            }
            WindowEvent::Resized(sz) => {
                let maximized = window.is_maximized().ok();
                let minimized = window.is_minimized().unwrap_or(false);
                if !minimized {
                    st.update_bounds(None, None, Some(sz.width), Some(sz.height), maximized);
                }
            }
            WindowEvent::CloseRequested { .. } => {
                let maximized = window.is_maximized().ok();
                st.update_bounds(None, None, None, None, maximized);
                st.persist();
            }
            _ => {}
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_geometry_clamps_minimums_and_keeps_valid_multi_monitor_position() {
        let monitors = [(0, 0, 1920, 1080), (1920, 0, 2560, 1440)];
        let tiny = SavedWindowGeometry {
            x: 2100,
            y: 120,
            width: 640,
            height: 400,
            maximized: false,
        };
        let clean = sanitize_geometry(&tiny, &monitors);
        assert_eq!(clean.x, 2100);
        assert_eq!(clean.y, 120);
        assert_eq!(clean.width, MIN_WINDOW_WIDTH);
        assert_eq!(clean.height, MIN_WINDOW_HEIGHT);
        assert!(!clean.maximized);
    }

    #[test]
    fn sanitize_geometry_recenters_when_monitor_is_disconnected() {
        let monitors = [(0, 0, 1920, 1080)];
        let offscreen = SavedWindowGeometry {
            x: 3200,
            y: 200,
            width: 1400,
            height: 900,
            maximized: true,
        };
        let clean = sanitize_geometry(&offscreen, &monitors);
        assert_eq!(clean.x, (1920 - 1400) / 2);
        assert_eq!(clean.y, (1080 - 900) / 2);
        assert_eq!(clean.width, 1400);
        assert_eq!(clean.height, 900);
        assert!(clean.maximized);
    }

    #[test]
    fn window_geometry_kv_round_trips() {
        let dir = std::env::temp_dir().join("aare_win_state_test");
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("window-state.cfg");
        let orig = SavedWindowGeometry {
            x: 160,
            y: 90,
            width: 1440,
            height: 900,
            maximized: false,
        };
        let st = WindowPersistenceState::new(Some(path.clone()), orig.clone());
        st.persist();
        let reloaded = load_geometry(&path).expect("saved state reloads");
        assert_eq!(reloaded, orig);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_dir(&dir);
    }

    #[test]
    fn sanitize_window_title_strips_controls_clamps_and_falls_back() {
        assert_eq!(sanitize_window_title(""), DEFAULT_WINDOW_TITLE);
        assert_eq!(sanitize_window_title("   \r\n\t  "), DEFAULT_WINDOW_TITLE);
        assert_eq!(
            sanitize_window_title("▶\tMy\r\nTrack\x07  —   AarE Archive "),
            "▶ My Track — AarE Archive"
        );
        let long = "音".repeat(MAX_WINDOW_TITLE_CHARS + 20);
        let clamped = sanitize_window_title(&long);
        assert_eq!(clamped.chars().count(), MAX_WINDOW_TITLE_CHARS);
        assert!(clamped.ends_with('…'));
    }
}
