#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "windows")]
#[no_mangle]
pub static NvOptimusEnablement: u32 = 1;

#[cfg(target_os = "windows")]
#[no_mangle]
pub static AmdPowerXpressRequestHighPerformance: i32 = 1;

pub mod ipc_types;
mod smtc;
pub mod text_decode;
mod tray;
mod window_state;

#[cfg(feature = "p04-library")]
mod library;

#[cfg(feature = "p02-audio")]
mod audio;

#[cfg(feature = "p03-media")]
mod media;

fn app_handler<R: tauri::Runtime>() -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static
{
    tauri::generate_handler![
        tray::app_set_close_to_tray,
        smtc::app_update_smtc,
        window_state::app_window_ready,
        window_state::app_set_window_title
    ]
}

fn main() {
    #[cfg(target_os = "windows")]
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--force-high-performance-gpu --enable-gpu-rasterization",
        );
    }

    let builder = tauri::Builder::default();
    let builder = window_state::install(builder);
    let builder = tray::install(builder);
    #[cfg(feature = "p02-audio")]
    let builder = audio::install(builder);
    #[cfg(feature = "p03-media")]
    let builder = media::install(builder);

    // Builder::setup replaces the previous hook. Keep all startup work together.
    let builder = builder.setup(|app| {
        #[cfg(feature = "p04-library")]
        library::setup(app)?;
        window_state::setup(app);
        tray::setup(app)?;
        smtc::setup(app);
        Ok(())
    });

    // Tauri has a single invoke handler. Forward each namespace exactly once.
    let builder = builder.invoke_handler(|invoke| {
        let name = invoke.message.command();
        if name.starts_with("app_") {
            return app_handler()(invoke);
        }
        #[cfg(feature = "p02-audio")]
        if name.starts_with("audio_") || name.starts_with("p02_") {
            return audio::handler()(invoke);
        }
        #[cfg(feature = "p03-media")]
        if name.starts_with("p03_") {
            return media::handler()(invoke);
        }
        #[cfg(feature = "p04-library")]
        if name.starts_with("library_") {
            return library::handler()(invoke);
        }
        false
    });
    builder
        .run(tauri::generate_context!())
        .expect("failed to start RhinE Desktop");
}
