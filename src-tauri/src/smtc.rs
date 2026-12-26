use serde::Deserialize;

#[derive(Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SmtcMetadataPayload {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub status: String,
    pub can_prev: bool,
    pub can_next: bool,
}

pub fn normalize_smtc_status(status: &str) -> &'static str {
    match status.trim().to_ascii_lowercase().as_str() {
        "playing" => "playing",
        "paused" => "paused",
        "stopped" => "stopped",
        _ => "closed",
    }
}

#[cfg(all(target_os = "windows", feature = "p03-media"))]
mod win_impl {
    use super::{normalize_smtc_status, SmtcMetadataPayload};
    use std::cell::RefCell;
    use tauri::{Emitter, Manager};
    use windows::{
        core::{factory, HSTRING},
        Foundation::TypedEventHandler,
        Media::{
            MediaPlaybackStatus, MediaPlaybackType, SystemMediaTransportControls,
            SystemMediaTransportControlsButton,
            SystemMediaTransportControlsButtonPressedEventArgs,
        },
        Win32::{
            Foundation::HWND,
            System::WinRT::ISystemMediaTransportControlsInterop,
        },
    };

    thread_local! {
        static SMTC_SLOT: RefCell<Option<SystemMediaTransportControls>> = const { RefCell::new(None) };
    }

    fn ensure_smtc<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
    ) -> Option<SystemMediaTransportControls> {
        let existing = SMTC_SLOT.with(|slot| slot.borrow().clone());
        if existing.is_some() {
            return existing;
        }
        let win = app.get_webview_window("main")?;
        let raw_hwnd = win.hwnd().ok()?;
        let hwnd = HWND(raw_hwnd.0);
        let interop = factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()
            .ok()?;
        let smtc: SystemMediaTransportControls = unsafe { interop.GetForWindow(hwnd).ok()? };
        let _ = smtc.SetIsEnabled(true);
        let _ = smtc.SetIsPlayEnabled(true);
        let _ = smtc.SetIsPauseEnabled(true);
        let _ = smtc.SetIsStopEnabled(true);
        let _ = smtc.SetIsPreviousEnabled(false);
        let _ = smtc.SetIsNextEnabled(false);

        let app_for_btn = app.clone();
        let handler = TypedEventHandler::<
            SystemMediaTransportControls,
            SystemMediaTransportControlsButtonPressedEventArgs,
        >::new(move |_sender, args| {
            if let Some(args) = args.as_ref() {
                if let Ok(button) = args.Button() {
                    let action = match button {
                        SystemMediaTransportControlsButton::Play => Some("play"),
                        SystemMediaTransportControlsButton::Pause => Some("pause"),
                        SystemMediaTransportControlsButton::Stop => Some("stop"),
                        SystemMediaTransportControlsButton::Previous => Some("prev"),
                        SystemMediaTransportControlsButton::Next => Some("next"),
                        _ => None,
                    };
                    if let Some(act) = action {
                        let _ = app_for_btn.emit("app://media-control", act);
                    }
                }
            }
            Ok(())
        });
        let _ = smtc.ButtonPressed(&handler);

        SMTC_SLOT.with(|slot| {
            *slot.borrow_mut() = Some(smtc.clone());
        });
        Some(smtc)
    }

    pub fn init_for_app<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = ensure_smtc(&handle);
        });
    }

    pub fn update_for_app<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        payload: SmtcMetadataPayload,
    ) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(smtc) = ensure_smtc(&handle) else {
                return;
            };
            let norm = normalize_smtc_status(&payload.status);
            let pb_status = match norm {
                "playing" => MediaPlaybackStatus::Playing,
                "paused" => MediaPlaybackStatus::Paused,
                "stopped" => MediaPlaybackStatus::Stopped,
                _ => MediaPlaybackStatus::Closed,
            };
            let _ = smtc.SetPlaybackStatus(pb_status);
            let _ = smtc.SetIsPreviousEnabled(payload.can_prev);
            let _ = smtc.SetIsNextEnabled(payload.can_next);

            if let Ok(updater) = smtc.DisplayUpdater() {
                if norm == "closed" && payload.title.trim().is_empty() {
                    let _ = updater.ClearAll();
                    let _ = updater.Update();
                } else {
                    let _ = updater.SetType(MediaPlaybackType::Music);
                    if let Ok(props) = updater.MusicProperties() {
                        let _ = props.SetTitle(&HSTRING::from(payload.title.as_str()));
                        let _ = props.SetArtist(&HSTRING::from(payload.artist.as_str()));
                        let _ = props.SetAlbumTitle(&HSTRING::from(payload.album.as_str()));
                    }
                    let _ = updater.Update();
                }
            }
        });
    }
}

#[cfg(not(all(target_os = "windows", feature = "p03-media")))]
mod win_impl {
    use super::SmtcMetadataPayload;
    pub fn init_for_app<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {}
    pub fn update_for_app<R: tauri::Runtime>(
        _app: &tauri::AppHandle<R>,
        _payload: SmtcMetadataPayload,
    ) {
    }
}

#[tauri::command]
pub fn app_update_smtc<R: tauri::Runtime>(payload: SmtcMetadataPayload, app: tauri::AppHandle<R>) {
    win_impl::update_for_app(&app, payload);
}

pub fn setup<R: tauri::Runtime>(app: &mut tauri::App<R>) {
    win_impl::init_for_app(app.handle());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_smtc_status_maps_known_values_and_defaults_closed() {
        assert_eq!(normalize_smtc_status("playing"), "playing");
        assert_eq!(normalize_smtc_status(" PLAYING "), "playing");
        assert_eq!(normalize_smtc_status("Paused"), "paused");
        assert_eq!(normalize_smtc_status("stopped"), "stopped");
        assert_eq!(normalize_smtc_status("idle"), "closed");
        assert_eq!(normalize_smtc_status(""), "closed");
    }

    #[test]
    fn smtc_payload_deserializes_camel_case_fields() {
        let json = r#"{
            "title": "01 · Starfall Over Rhine",
            "artist": "AarE Archive",
            "album": "ARC-001",
            "status": "playing",
            "canPrev": false,
            "canNext": true
        }"#;
        let parsed: SmtcMetadataPayload = serde_json::from_str(json).expect("valid smtc json");
        assert_eq!(parsed.title, "01 · Starfall Over Rhine");
        assert_eq!(parsed.artist, "AarE Archive");
        assert_eq!(parsed.album, "ARC-001");
        assert_eq!(parsed.status, "playing");
        assert!(!parsed.can_prev);
        assert!(parsed.can_next);
    }
}
