use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    image::Image,
    menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};

pub struct TrayState {
    close_to_tray: AtomicBool,
    quitting: AtomicBool,
}

impl Default for TrayState {
    fn default() -> Self {
        Self::new()
    }
}

impl TrayState {
    pub fn new() -> Self {
        Self {
            close_to_tray: AtomicBool::new(false),
            quitting: AtomicBool::new(false),
        }
    }

    pub fn set_close_to_tray(&self, enabled: bool) {
        self.close_to_tray.store(enabled, Ordering::Relaxed);
    }

    pub fn close_to_tray(&self) -> bool {
        self.close_to_tray.load(Ordering::Relaxed)
    }

    pub fn mark_quitting(&self) {
        self.quitting.store(true, Ordering::Relaxed);
    }

    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::Relaxed)
    }
}

/// Builds a crisp 32x32 RGBA AarE mark for the Windows notification tray:
/// obsidian background, hairline border, ivory 'A' apex, signature #ff7a01 bar, and white tail.
pub fn build_aare_tray_rgba() -> Vec<u8> {
    const SIZE: usize = 32;
    let mut px = vec![0u8; SIZE * SIZE * 4];
    for y in 0..SIZE {
        for x in 0..SIZE {
            let idx = (y * SIZE + x) * 4;
            let border = x == 0 || y == 0 || x == SIZE - 1 || y == SIZE - 1;
            let orange_bar = (15..=17).contains(&y) && (3..=22).contains(&x);
            let white_tail = (15..=17).contains(&y) && (23..=28).contains(&x);
            let accent_pip = (3..=5).contains(&y) && (25..=28).contains(&x);
            let in_a_rows = (6..=24).contains(&y);
            let t = (y as f32 - 6.0) / 18.0;
            let cx_l = 14.8 - 6.6 * t;
            let cx_r = 17.2 + 6.6 * t;
            let a_leg = in_a_rows && (((x as f32 - cx_l).abs() <= 1.8) || ((x as f32 - cx_r).abs() <= 1.8));
            let (r, g, b, a) = if orange_bar || accent_pip {
                (0xff, 0x7a, 0x01, 0xff)
            } else if white_tail || a_leg {
                (0xf2, 0xf0, 0xea, 0xff)
            } else if border {
                (0x36, 0x38, 0x3b, 0xff)
            } else {
                (0x14, 0x15, 0x16, 0xff)
            };
            px[idx] = r;
            px[idx + 1] = g;
            px[idx + 2] = b;
            px[idx + 3] = a;
        }
    }
    px
}

fn reveal_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[tauri::command]
pub fn app_set_close_to_tray(enabled: bool, state: tauri::State<'_, TrayState>) {
    state.set_close_to_tray(enabled);
}

pub fn setup<R: tauri::Runtime>(app: &mut tauri::App<R>) -> tauri::Result<()> {
    let show = MenuItemBuilder::with_id("tray_show", "打开主界面 / Show AarE").build(app)?;
    let toggle = MenuItemBuilder::with_id("tray_toggle", "播放 / 暂停  Play / Pause").build(app)?;
    let prev = MenuItemBuilder::with_id("tray_prev", "上一曲  Previous").build(app)?;
    let next = MenuItemBuilder::with_id("tray_next", "下一曲  Next").build(app)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let end_sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItemBuilder::with_id("tray_quit", "退出  Quit AarE").build(app)?;

    let menu = MenuBuilder::new(app)
        .items(&[&show, &sep, &toggle, &prev, &next, &end_sep, &quit])
        .build()?;

    let icon = Image::new_owned(build_aare_tray_rgba(), 32, 32);
    let _tray = TrayIconBuilder::with_id("aare-main-tray")
        .icon(icon)
        .tooltip("AarE Archive")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                reveal_main_window(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_show" => reveal_main_window(app),
            "tray_toggle" => {
                let _ = app.emit("app://media-control", "toggle");
            }
            "tray_prev" => {
                let _ = app.emit("app://media-control", "prev");
            }
            "tray_next" => {
                let _ = app.emit("app://media-control", "next");
            }
            "tray_quit" => {
                if let Some(st) = app.try_state::<TrayState>() {
                    st.mark_quitting();
                }
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;
    Ok(())
}

pub fn install<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.manage(TrayState::new()).on_window_event(|window, event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if window.label() == "main" {
                if let Some(st) = window.app_handle().try_state::<TrayState>() {
                    if st.close_to_tray() && !st.is_quitting() {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_icon_has_expected_dimensions_and_accent() {
        let rgba = build_aare_tray_rgba();
        assert_eq!(rgba.len(), 32 * 32 * 4);
        let center_orange = (16 * 32 + 16) * 4;
        assert_eq!(&rgba[center_orange..center_orange + 4], &[0xff, 0x7a, 0x01, 0xff]);
        let white_mark = (16 * 32 + 25) * 4;
        assert_eq!(&rgba[white_mark..white_mark + 4], &[0xf2, 0xf0, 0xea, 0xff]);
        let bg = (26 * 32 + 16) * 4;
        assert_eq!(&rgba[bg..bg + 4], &[0x14, 0x15, 0x16, 0xff]);
    }

    #[test]
    fn tray_state_tracks_close_and_quit_flags() {
        let st = TrayState::new();
        assert!(!st.close_to_tray());
        assert!(!st.is_quitting());
        st.set_close_to_tray(true);
        assert!(st.close_to_tray());
        st.mark_quitting();
        assert!(st.is_quitting());
    }
}
