#[cfg(windows)]
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(windows)]
use std::time::{Duration, Instant};

#[cfg(windows)]
use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Runtime};

use super::{open_fast, refresh, scan, ScanActiveGuard, ScanCoordinator};

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LibraryChangedEvent {
    root_id: i64,
    stats: scan::Stats,
}

pub(super) struct WatcherCtrl {
    enabled: AtomicBool,
    reload_requested: AtomicBool,
    #[cfg(windows)]
    wake_handle: Mutex<usize>,
}

impl WatcherCtrl {
    pub fn new(initial_enabled: bool) -> Self {
        Self {
            enabled: AtomicBool::new(initial_enabled),
            reload_requested: AtomicBool::new(true),
            #[cfg(windows)]
            wake_handle: Mutex::new(0),
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Acquire)
    }

    pub fn set_enabled(&self, enabled: bool) -> bool {
        // A disabled watcher closes all directory handles. Request a rebuild
        // before waking it even if on/off changes happen in quick succession.
        if enabled {
            self.reload_requested.store(true, Ordering::Release);
        }
        self.enabled.store(enabled, Ordering::Release);
        self.wake();
        enabled
    }

    pub fn request_reload(&self) {
        self.reload_requested.store(true, Ordering::Release);
        self.wake();
    }

    #[cfg(windows)]
    fn set_wake_handle(&self, raw: usize) {
        if let Ok(mut g) = self.wake_handle.lock() {
            *g = raw;
        }
    }

    fn wake(&self) {
        #[cfg(windows)]
        if let Ok(g) = self.wake_handle.lock() {
            if *g != 0 {
                unsafe {
                    win_watch::SetEvent(*g as win_watch::HANDLE);
                }
            }
        }
    }
}

#[cfg(windows)]
mod win_watch {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    pub type HANDLE = *mut c_void;
    pub const INVALID_HANDLE_VALUE: HANDLE = (-1isize) as HANDLE;
    pub const WAIT_OBJECT_0: u32 = 0x0000_0000;
    pub const WAIT_TIMEOUT: u32 = 0x0000_0102;
    pub const FILE_NOTIFY_CHANGE_FILE_NAME: u32 = 0x0000_0001;
    pub const FILE_NOTIFY_CHANGE_DIR_NAME: u32 = 0x0000_0002;
    pub const FILE_NOTIFY_CHANGE_SIZE: u32 = 0x0000_0008;
    pub const FILE_NOTIFY_CHANGE_LAST_WRITE: u32 = 0x0000_0010;

    #[link(name = "kernel32")]
    extern "system" {
        pub fn FindFirstChangeNotificationW(
            lp_path_name: *const u16,
            b_watch_subtree: i32,
            dw_notify_filter: u32,
        ) -> HANDLE;
        pub fn FindNextChangeNotification(h_change_handle: HANDLE) -> i32;
        pub fn FindCloseChangeNotification(h_change_handle: HANDLE) -> i32;
        pub fn CreateEventW(
            lp_event_attributes: *const c_void,
            b_manual_reset: i32,
            b_initial_state: i32,
            lp_name: *const u16,
        ) -> HANDLE;
        pub fn SetEvent(h_event: HANDLE) -> i32;
        pub fn WaitForMultipleObjects(
            n_count: u32,
            lp_handles: *const HANDLE,
            b_wait_all: i32,
            dw_milliseconds: u32,
        ) -> u32;
    }

    pub fn open_dir_watch(path: &Path) -> Option<HANDLE> {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let h = unsafe {
            FindFirstChangeNotificationW(
                wide.as_ptr(),
                1,
                FILE_NOTIFY_CHANGE_FILE_NAME
                    | FILE_NOTIFY_CHANGE_DIR_NAME
                    | FILE_NOTIFY_CHANGE_SIZE
                    | FILE_NOTIFY_CHANGE_LAST_WRITE,
            )
        };
        if h.is_null() || h == INVALID_HANDLE_VALUE {
            None
        } else {
            Some(h)
        }
    }
}

#[cfg(windows)]
fn load_online_roots(db_path: &std::path::Path) -> Vec<(i64, PathBuf)> {
    let Ok(db) = Connection::open(db_path) else {
        return Vec::new();
    };
    let Ok(mut stmt) = db.prepare("SELECT id, mount FROM root WHERE online=1 ORDER BY id") else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
    else {
        return Vec::new();
    };
    rows.filter_map(|res| {
        let (id, mount) = res.ok()?;
        let p = PathBuf::from(mount);
        p.is_dir().then_some((id, p))
    })
    .collect()
}

pub(super) fn spawn_watcher<R: Runtime>(
    app: AppHandle<R>,
    db_path: PathBuf,
    coordinator: Arc<ScanCoordinator>,
    ctrl: Arc<WatcherCtrl>,
) {
    #[cfg(not(windows))]
    {
        let _ = (app, db_path, coordinator, ctrl);
    }

    #[cfg(windows)]
    {
        std::thread::Builder::new()
            .name("aare-library-watcher".into())
            .spawn(move || {
                let wake_ev = unsafe {
                    win_watch::CreateEventW(std::ptr::null(), 0, 0, std::ptr::null())
                };
                if wake_ev.is_null() {
                    return;
                }
                ctrl.set_wake_handle(wake_ev as usize);

                let mut watched: Vec<(i64, win_watch::HANDLE)> = Vec::new();
                let mut pending_dirty: HashMap<i64, Instant> = HashMap::new();

                let close_all = |list: &mut Vec<(i64, win_watch::HANDLE)>| {
                    for (_, h) in list.drain(..) {
                        unsafe {
                            win_watch::FindCloseChangeNotification(h);
                        }
                    }
                };

                loop {
                    let enabled = ctrl.is_enabled();
                    if !enabled {
                        close_all(&mut watched);
                        pending_dirty.clear();
                        let h = [wake_ev];
                        unsafe {
                            win_watch::WaitForMultipleObjects(1, h.as_ptr(), 0, 5_000);
                        }
                        continue;
                    }

                    if ctrl.reload_requested.swap(false, Ordering::AcqRel) {
                        close_all(&mut watched);
                        for (rid, path) in load_online_roots(&db_path) {
                            if let Some(h) = win_watch::open_dir_watch(&path) {
                                watched.push((rid, h));
                            }
                        }
                    }

                    let mut handles = Vec::with_capacity(1 + watched.len());
                    handles.push(wake_ev);
                    for (_, h) in &watched {
                        handles.push(*h);
                    }

                    // Win32 accepts at most MAXIMUM_WAIT_OBJECTS handles per
                    // call. Block on the first group, poll the others each tick.
                    let timeout_ms = if pending_dirty.is_empty() && handles.len() <= 64 {
                        4_000
                    } else {
                        350
                    };
                    for (group, chunk) in handles.chunks(64).enumerate() {
                        let wait = unsafe {
                            win_watch::WaitForMultipleObjects(
                                chunk.len() as u32,
                                chunk.as_ptr(),
                                0,
                                if group == 0 { timeout_ms } else { 0 },
                            )
                        };
                        if wait == win_watch::WAIT_TIMEOUT {
                            continue;
                        }
                        let offset = wait.wrapping_sub(win_watch::WAIT_OBJECT_0) as usize;
                        if offset >= chunk.len() {
                            // A handle may have become invalid, e.g. a removed drive.
                            ctrl.request_reload();
                            break;
                        }
                        let index = group * 64 + offset;
                        if index == 0 {
                            break;
                        }
                        let (rid, h) = watched[index - 1];
                        pending_dirty.insert(rid, Instant::now());
                        if unsafe { win_watch::FindNextChangeNotification(h) } == 0 {
                            // Keep this pending root across reload so the next
                            // refresh can mark an unplugged volume offline.
                            ctrl.request_reload();
                        }
                    }

                    if !pending_dirty.is_empty()
                        && ctrl.is_enabled()
                        && !coordinator.active.load(Ordering::Acquire)
                    {
                        let ready_ids: Vec<i64> = pending_dirty
                            .iter()
                            .filter_map(|(&rid, &ts)| {
                                (ts.elapsed() >= Duration::from_millis(1500)).then_some(rid)
                            })
                            .collect();
                        for rid in ready_ids {
                            if !ctrl.is_enabled() { break; }
                            let Ok(guard) = ScanActiveGuard::acquire(&coordinator) else { break };
                            pending_dirty.remove(&rid);
                            let res = open_fast(&db_path).and_then(|mut db| match refresh(&mut db, rid) {
                                Ok(stats) => Ok(stats),
                                Err(_) if !db.prepare("SELECT 1 FROM root WHERE id=? AND online=1")?.exists([rid])? => {
                                    ctrl.request_reload();
                                    Ok(scan::Stats { changed: 1, ..Default::default() })
                                }
                                Err(e) => Err(e),
                            });
                            drop(guard);
                            match res {
                                Ok(stats) if stats.added + stats.changed + stats.moved + stats.missing > 0 => {
                                    let _ = app.emit("library://changed", LibraryChangedEvent { root_id: rid, stats });
                                }
                                Ok(_) => {}
                                Err(_) => {
                                    // A file may be temporarily locked during an import.
                                    pending_dirty.insert(rid, Instant::now());
                                }
                            }
                        }
                    }
                }
            })
            .ok();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enabling_watcher_rebuilds_closed_handles() {
        let ctrl = WatcherCtrl::new(true);
        ctrl.reload_requested.store(false, Ordering::Release);
        assert!(!ctrl.set_enabled(false));
        assert!(ctrl.set_enabled(true));
        assert!(ctrl.reload_requested.load(Ordering::Acquire));
    }
}
