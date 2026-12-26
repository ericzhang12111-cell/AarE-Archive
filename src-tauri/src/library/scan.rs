use super::*;
use std::collections::{HashMap, HashSet};
use std::io::{self, Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Instant, UNIX_EPOCH};

#[derive(Serialize, Default, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct Stats {
    pub added: usize,
    pub changed: usize,
    pub reused: usize,
    pub moved: usize,
    pub missing: usize,
    pub elapsed: u128,
    pub skipped: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct ScanProgressEvent {
    pub active: bool,
    pub root_id: Option<i64>,
    pub phase: String,
    pub scanned: usize,
    pub added: usize,
    pub reused: usize,
    pub current_path: String,
}

#[derive(Default)]
pub(super) struct ScanControl<'a> {
    pub root_id: Option<i64>,
    pub cancel: Option<&'a AtomicBool>,
    pub on_progress: Option<&'a (dyn Fn(ScanProgressEvent) + Send + Sync)>,
}

#[cfg(windows)]
pub(super) fn location(path: &Path) -> Result<(String, String)> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use windows_sys::Win32::Storage::FileSystem::{
        GetVolumeNameForVolumeMountPointW, GetVolumePathNameW,
    };
    let full: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut mount = vec![0u16; 32768];
    let mut guid = [0u16; 64];
    // Both Win32 calls receive NUL-terminated strings and sized output buffers.
    unsafe {
        if GetVolumePathNameW(full.as_ptr(), mount.as_mut_ptr(), mount.len() as u32) == 0
            || GetVolumeNameForVolumeMountPointW(
                mount.as_ptr(),
                guid.as_mut_ptr(),
                guid.len() as u32,
            ) == 0
        {
            return Err(io::Error::last_os_error().into());
        }
    }
    let prefix = std::ffi::OsString::from_wide(
        &mount[..mount.iter().position(|n| *n == 0).ok_or("invalid volume")?],
    );
    let rel = path.strip_prefix(Path::new(&prefix))?;
    Ok((
        String::from_utf16(&guid[..guid.iter().position(|n| *n == 0).ok_or("invalid GUID")?])?,
        text(rel)?,
    ))
}

#[cfg(not(windows))]
pub(super) fn location(path: &Path) -> Result<(String, String)> {
    use std::os::unix::fs::MetadataExt;
    Ok((path.metadata()?.dev().to_string(), text(path)?))
}

pub(super) fn resolve(mount: &str, volume: &str, relative: &str) -> Option<PathBuf> {
    let matches = |path: &Path| {
        path.is_dir() && matches!(location(path), Ok((v,r)) if v == volume && r == relative)
    };
    if matches(Path::new(mount)) {
        return Some(mount.into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        use windows_sys::Win32::Storage::FileSystem::GetVolumePathNamesForVolumeNameW;
        let guid: Vec<u16> = volume.encode_utf16().chain(Some(0)).collect();
        let mut names = vec![0u16; 32768];
        let mut used = 0;
        // Ask only for mount points of the exact volume the user previously selected.
        if unsafe {
            GetVolumePathNamesForVolumeNameW(
                guid.as_ptr(),
                names.as_mut_ptr(),
                names.len() as u32,
                &mut used,
            )
        } != 0
        {
            for name in names.split(|c| *c == 0).take_while(|s| !s.is_empty()) {
                let candidate = PathBuf::from(std::ffi::OsString::from_wide(name)).join(relative);
                if matches(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

#[cfg(windows)]
fn file_key(f: &fs::File) -> Option<String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // The file remains open for the duration of this call.
    if unsafe { GetFileInformationByHandle(f.as_raw_handle(), &mut info) } == 0
        || info.nNumberOfLinks != 1
    {
        return None;
    }
    let id = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    (id != 0).then(|| {
        format!(
            "{}:{}:{}",
            id, info.ftCreationTime.dwHighDateTime, info.ftCreationTime.dwLowDateTime
        )
    })
}
#[cfg(not(windows))]
fn file_key(f: &fs::File) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let m = f.metadata().ok()?;
    (m.nlink() == 1).then(|| format!("{}:{}", m.dev(), m.ino()))
}

#[cfg(feature = "stage1")]
pub(super) fn distinct_files(a: &fs::File, b: &fs::File) -> io::Result<bool> {
    #[cfg(windows)]
    fn identity(file: &fs::File) -> io::Result<(u32, u64)> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // The borrowed file handle remains open until the call returns.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let index = u64::from(info.nFileIndexHigh) << 32 | u64::from(info.nFileIndexLow);
        if index == 0 {
            return Err(io::Error::other("无法验证文件编号"));
        }
        Ok((info.dwVolumeSerialNumber, index))
    }
    #[cfg(not(windows))]
    fn identity(file: &fs::File) -> io::Result<(u64, u64)> {
        use std::os::unix::fs::MetadataExt;
        let meta = file.metadata()?;
        Ok((meta.dev(), meta.ino()))
    }
    Ok(identity(a)? != identity(b)?)
}

// Recheck identity against the handle passed to the media registry. A new
// occupant of a previously indexed path must not inherit its authorization.
#[cfg(feature = "stage1")]
pub(super) fn matches_index(
    file: &mut fs::File,
    key: Option<&str>,
    hash: &str,
) -> io::Result<bool> {
    if let Some(expected) = key {
        return Ok(file_key(file).as_deref() == Some(expected));
    }
    let size = file.metadata()?.len();
    Ok(fingerprint(file, size, &mut [0; 64 * 1024])? == hash)
}

pub(super) fn modified_key(time: std::time::SystemTime) -> String {
    match time.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_nanos().to_string(),
        Err(e) => format!("-{}", e.duration().as_nanos()),
    }
}

fn text(p: &Path) -> Result<String> {
    Ok(p.to_str().ok_or("路径无法无损转换为 UTF-8")?.to_owned())
}

fn kind(path: &Path) -> Option<&'static str> {
    Some(
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "jpg" | "jpeg" | "png" | "avif" | "gif" | "bmp" | "webp" | "tiff" | "tif" | "heic"
            | "dng" | "cr2" | "cr3" | "nef" | "arw" | "raf" => "photo",
            "mp3" | "flac" | "wav" | "alac" | "aac" | "m4a" | "ogg" => "audio",
            "mp4" | "webm" | "mkv" | "mov" | "avi" | "m4v" | "wmv" => "video",
            _ => return None,
        },
    )
}

fn fingerprint(f: &mut fs::File, size: u64, buf: &mut [u8]) -> io::Result<String> {
    f.seek(SeekFrom::Start(0))?;
    let mut h = blake3::Hasher::new();
    h.update(&size.to_le_bytes());
    let block = buf.len() as u64;
    if size <= 3 * block {
        let mut left = size as usize;
        while left > 0 {
            let n = left.min(buf.len());
            f.read_exact(&mut buf[..n])?;
            h.update(&buf[..n]);
            left -= n;
        }
    } else {
        for pos in [0, (size - block) / 2, size - block] {
            f.seek(SeekFrom::Start(pos))?;
            f.read_exact(buf)?;
            h.update(buf);
        }
    }
    Ok(h.finalize().to_hex().to_string())
}

// Windows may preserve the destination name's previous creation time on rename.
// Match by volume-relative file index first and verify changed timestamps by sample.
fn identity(key: &str) -> &str {
    #[cfg(windows)]
    {
        key.split(':').next().unwrap_or(key)
    }
    #[cfg(not(windows))]
    {
        key
    }
}

struct Prior {
    key: Option<String>,
    id: i64,
    size: u64,
    modified: String,
    present: bool,
    path: String,
    hash: String,
    #[cfg(feature = "stage1")]
    has_meta: bool,
}

struct Change {
    path: String,
    kind: &'static str,
    size: u64,
    modified: String,
    hash: String,
    key: Option<String>,
    prior: Option<i64>,
    #[cfg(feature = "stage1")]
    meta: Option<super::metadata::ExtractedMeta>,
}

#[cfg(feature = "stage1")]
struct PriorCue {
    id: i64,
    size: u64,
    modified: String,
    present: bool,
    fingerprint: String,
}

#[cfg(feature = "stage1")]
struct SeenCue {
    rel_path: String,
    size: u64,
    modified: String,
    full_path: PathBuf,
}

#[cfg(feature = "stage1")]
struct PreparedCue {
    rel_path: String,
    size: u64,
    modified: String,
    fingerprint: String,
    parsed: super::cue::ParsedCueSheet,
}

fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

fn check_cancelled(control: &ScanControl<'_>) -> Result<()> {
    if control
        .cancel
        .is_some_and(|flag| flag.load(Ordering::Acquire))
    {
        return Err("SCAN_CANCELLED".into());
    }
    Ok(())
}

#[cfg(feature = "stage1")]
pub(super) fn delete_items_cascade(tx: &rusqlite::Transaction<'_>, item_ids: &[i64]) -> Result<()> {
    for &item_id in item_ids {
        tx.prepare_cached("DELETE FROM case_resume WHERE item=?")?
            .execute([item_id])?;
        tx.prepare_cached("DELETE FROM exclusion WHERE item=?")?
            .execute([item_id])?;
        tx.prepare_cached("DELETE FROM member WHERE item=?")?
            .execute([item_id])?;
        tx.prepare_cached("DELETE FROM item_slice WHERE item=?")?
            .execute([item_id])?;
        tx.prepare_cached("DELETE FROM item_asset WHERE item=?")?
            .execute([item_id])?;
        tx.prepare_cached("DELETE FROM item WHERE id=?")?
            .execute([item_id])?;
    }
    Ok(())
}

#[cfg(feature = "stage1")]
fn index_metadata(
    tx: &rusqlite::Transaction<'_>,
    root: i64,
    asset: i64,
    path: &str,
    meta: Option<&super::metadata::ExtractedMeta>,
    changed: bool,
) -> Result<()> {
    // NULL means pre-index upgrade. The empty string records a completed
    // scan with no embedded art (including files without any readable tags).
    let art_key = meta.and_then(|m| m.art_key.as_deref()).unwrap_or("");
    tx.prepare_cached(
        "INSERT INTO asset_catalog(asset,root,folder,art_key) VALUES(?,?,?,?)
         ON CONFLICT(asset) DO UPDATE SET root=excluded.root,folder=excluded.folder,art_key=excluded.art_key",
    )?.execute(params![asset, root, super::cases::folder_group_key(path), art_key])?;
    if let Some(meta) = meta {
        upsert_asset_meta(tx, asset, meta)?;
    } else if changed {
        tx.prepare_cached("DELETE FROM asset_meta WHERE asset=?")?.execute([asset])?;
    }
    Ok(())
}

#[cfg(feature = "stage1")]
fn upsert_asset_meta(
    tx: &rusqlite::Transaction<'_>,
    asset_id: i64,
    meta: &super::metadata::ExtractedMeta,
) -> Result<()> {
    tx.prepare_cached(
        "INSERT INTO asset_meta(
            asset,title,artist,album,album_artist,track_no,disc_no,year,genre,
            duration_us,sample_rate,channels,bit_depth,
            rg_track_gain,rg_track_peak,rg_album_gain,rg_album_peak,
            camera_make,camera_model,lens,captured_at,width,height
         ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23)
         ON CONFLICT(asset) DO UPDATE SET
            title=excluded.title, artist=excluded.artist, album=excluded.album,
            album_artist=excluded.album_artist, track_no=excluded.track_no, disc_no=excluded.disc_no,
            year=excluded.year, genre=excluded.genre, duration_us=excluded.duration_us,
            sample_rate=excluded.sample_rate, channels=excluded.channels, bit_depth=excluded.bit_depth,
            rg_track_gain=excluded.rg_track_gain, rg_track_peak=excluded.rg_track_peak,
            rg_album_gain=excluded.rg_album_gain, rg_album_peak=excluded.rg_album_peak,
            camera_make=excluded.camera_make, camera_model=excluded.camera_model,
            lens=excluded.lens, captured_at=excluded.captured_at,
            width=excluded.width, height=excluded.height",
    )?
    .execute(params![
        asset_id,
        meta.title,
        meta.artist,
        meta.album,
        meta.album_artist,
        meta.track_no,
        meta.disc_no,
        meta.year,
        meta.genre,
        meta.duration_us,
        meta.sample_rate,
        meta.channels,
        meta.bit_depth,
        meta.rg_track_gain,
        meta.rg_track_peak,
        meta.rg_album_gain,
        meta.rg_album_peak,
        meta.camera_make,
        meta.camera_model,
        meta.lens,
        meta.captured_at,
        meta.width,
        meta.height
    ])?;
    Ok(())
}

#[cfg(feature = "stage1")]
pub(super) fn refresh_item_search(tx: &rusqlite::Transaction<'_>, item_id: i64) -> Result<()> {
    tx.prepare_cached("DELETE FROM item_search WHERE rowid=?")?
        .execute([item_id])?;
    tx.prepare_cached(
        "INSERT INTO item_search(rowid, path, title, artist, album, camera, year_text)
         SELECT x.item,
                a.path,
                coalesce(s.title, am.title, ''),
                coalesce(s.artist, am.artist, am.album_artist, ''),
                coalesce(s.album, am.album, ''),
                trim(coalesce(am.camera_make,'') || ' ' || coalesce(am.camera_model,'') || ' ' || coalesce(am.lens,'')),
                coalesce(cast(coalesce(s.year, am.year) AS TEXT), '')
         FROM item_asset x
         JOIN asset a ON a.id = x.asset
         LEFT JOIN asset_meta am ON am.asset = a.id
         LEFT JOIN item_slice s ON s.item = x.item
         WHERE x.item = ?1 AND x.role = 'primary'
         LIMIT 1",
    )?
    .execute([item_id])?;
    Ok(())
}

#[cfg(test)]
pub(super) fn index(
    db: &mut Connection,
    base: &Path,
    volume: &str,
    relative: &str,
) -> Result<Stats> {
    index_with_control(db, base, volume, relative, &ScanControl::default(), || Ok(()))
}

pub(super) fn scan_volume_with_control(
    db: &mut Connection,
    base: &Path,
    volume: &str,
    relative: &str,
    control: &ScanControl<'_>,
) -> Result<Stats> {
    index_with_control(db, base, volume, relative, control, || {
        let (v, r) = location(base)?;
        if v != volume || r != relative || !base.is_dir() {
            return Err("扫描期间卷发生变化，已保留旧索引".into());
        }
        Ok(())
    })
}

#[cfg(test)]
pub(super) fn index_with(
    db: &mut Connection,
    base: &Path,
    volume: &str,
    relative: &str,
    before_commit: impl FnOnce() -> Result<()>,
) -> Result<Stats> {
    index_with_control(
        db,
        base,
        volume,
        relative,
        &ScanControl::default(),
        before_commit,
    )
}

pub(super) fn index_with_control(
    db: &mut Connection,
    base: &Path,
    volume: &str,
    relative: &str,
    control: &ScanControl<'_>,
    before_commit: impl FnOnce() -> Result<()>,
) -> Result<Stats> {
    let start = Instant::now();
    let mut stats = Stats::default();
    if is_link(&base.symlink_metadata()?) {
        return Err("请选择实际目录，不能选择目录链接".into());
    }
    let mount = text(base)?;
    // Serialize scans, but leave SQLite free for concurrent picks throughout file I/O.
    static SCAN: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = SCAN.lock().map_err(|_| "scan lock poisoned")?;

    let mut old = HashMap::new();
    let mut live = HashMap::new();
    let mut history: HashMap<String, Vec<i64>> = HashMap::new();
    let mut paths = HashMap::new();

    #[cfg(feature = "stage1")]
    let mut old_cues: HashMap<String, PriorCue> = HashMap::new();

    {
        #[cfg(feature = "stage1")]
        let sql = "SELECT a.id,a.path,a.bytes,a.modified,a.present,a.file_key,a.fingerprint,
                          EXISTS(SELECT 1 FROM asset_catalog ac WHERE ac.asset=a.id AND ac.art_key IS NOT NULL) AS has_meta
                   FROM asset a JOIN root r ON a.root=r.id WHERE r.volume=? AND r.relative=?";
        #[cfg(not(feature = "stage1"))]
        let sql = "SELECT a.id,a.path,a.bytes,a.modified,a.present,a.file_key,a.fingerprint
                   FROM asset a JOIN root r ON a.root=r.id WHERE r.volume=? AND r.relative=?";
        let mut q = db.prepare(sql)?;
        let mut rows = q.query(params![volume, relative])?;
        while let Some(r) = rows.next()? {
            let id = r.get::<_, i64>(0)?;
            let prior = Prior {
                key: r.get(5)?,
                id,
                path: r.get(1)?,
                size: r.get(2)?,
                modified: r.get(3)?,
                present: r.get(4)?,
                hash: r.get(6)?,
                #[cfg(feature = "stage1")]
                has_meta: r.get(7)?,
            };
            if let Some(raw) = prior.key.as_deref() {
                let key = identity(raw).to_owned();
                if prior.present {
                    live.insert(key, id);
                } else {
                    history.entry(key).or_default().push(id);
                }
            } else if prior.present {
                paths.insert(prior.path.clone(), id);
            }
            old.insert(id, prior);
        }
    }

    #[cfg(feature = "stage1")]
    {
        let mut cq = db.prepare(
            "SELECT c.id, c.path, c.bytes, c.modified, c.present, c.fingerprint
             FROM cue_sheet c JOIN root r ON c.root=r.id
             WHERE r.volume=? AND r.relative=?",
        )?;
        let mut crows = cq.query(params![volume, relative])?;
        while let Some(r) = crows.next()? {
            old_cues.insert(
                r.get(1)?,
                PriorCue {
                    id: r.get(0)?,
                    size: r.get(2)?,
                    modified: r.get(3)?,
                    present: r.get(4)?,
                    fingerprint: r.get(5)?,
                },
            );
        }
    }

    let mut seen = HashSet::new();
    let mut pending = Vec::new();
    #[cfg(feature = "stage1")]
    let mut backfill_metas = Vec::new();
    #[cfg(feature = "stage1")]
    let mut seen_cues: Vec<SeenCue> = Vec::new();
    #[cfg(feature = "stage1")]
    let mut dirty_cue_dirs: HashSet<String> = HashSet::new();

    let mut stack = vec![base.to_owned()];
    let mut buf = vec![0u8; 65536];
    let mut scanned_files = 0usize;
    let mut last_progress = Instant::now();

    if let Some(emit) = control.on_progress {
        emit(ScanProgressEvent {
            active: true,
            root_id: control.root_id,
            phase: "walking".into(),
            scanned: 0,
            added: 0,
            reused: 0,
            current_path: mount.clone(),
        });
    }

    while let Some(dir) = stack.pop() {
        check_cancelled(control)?;
        // Fail the whole snapshot if enumeration is incomplete. Never infer deletions on I/O errors.
        for entry in fs::read_dir(dir)? {
            check_cancelled(control)?;
            let entry = entry?;
            let p = entry.path();
            let m = entry.metadata()?;
            if is_link(&m) {
                stats.skipped += 1;
                continue;
            }
            if m.is_dir() {
                stack.push(p);
                continue;
            }
            if !m.is_file() {
                continue;
            }

            #[cfg(feature = "stage1")]
            if p.extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("cue"))
                && m.len() <= 512 * 1024
            {
                let rel_path = text(p.strip_prefix(base)?)?;
                let size = m.len();
                let modified = modified_key(m.modified()?);
                seen_cues.push(SeenCue {
                    rel_path,
                    size,
                    modified,
                    full_path: p,
                });
                continue;
            }

            let Some(kind) = kind(&p) else { continue };
            let path = text(p.strip_prefix(base)?)?;
            let size = m.len();
            let modified = modified_key(m.modified()?);
            scanned_files += 1;

            if let Some(emit) = control.on_progress {
                if last_progress.elapsed().as_millis() >= 90 {
                    last_progress = Instant::now();
                    emit(ScanProgressEvent {
                        active: true,
                        root_id: control.root_id,
                        phase: "walking".into(),
                        scanned: scanned_files,
                        added: pending.len(),
                        reused: stats.reused,
                        current_path: path.clone(),
                    });
                }
            }

            let mut f = fs::File::open(&p).map_err(|e| format!("{} · {e}", p.display()))?;
            let key = file_key(&f);
            let candidate = match &key {
                Some(k) => live.get(identity(k)).copied(),
                None => paths.get(&path).copied(),
            }
            .filter(|id| !seen.contains(id))
            .and_then(|id| old.get(&id));
            if let Some(prev) = candidate {
                if key.is_some()
                    && prev.key == key
                    && prev.present
                    && prev.path == path
                    && prev.size == size
                    && prev.modified == modified
                {
                    seen.insert(prev.id);
                    stats.reused += 1;
                    #[cfg(feature = "stage1")]
                    if !prev.has_meta {
                        let meta = super::metadata::extract_from_open_file(&p, kind, &mut f);
                        backfill_metas.push((prev.id, meta));
                    }
                    continue;
                }
            }
            let hash = fingerprint(&mut f, size, &mut buf)?;
            // A live file ID follows moves even during edits. Historical IDs can
            // be recycled, so require one matching sample and no live owner.
            let historical = key
                .as_ref()
                .map(|k| identity(k))
                .filter(|k| !live.contains_key(*k))
                .and_then(|k| history.get(k))
                .and_then(|ids| {
                    let mut matches = ids
                        .iter()
                        .copied()
                        .filter(|id| old[id].hash == hash && !seen.contains(id));
                    let first = matches.next()?;
                    matches.next().is_none().then_some(first)
                });
            let prior = candidate
                .filter(|prev| prev.hash == hash || (key.is_some() && prev.key == key))
                .map(|p| p.id)
                .or(historical);
            if let Some(id) = prior {
                seen.insert(id);
            }
            #[cfg(feature = "stage1")]
            let meta = super::metadata::extract_from_open_file(&p, kind, &mut f);
            #[cfg(feature = "stage1")]
            if kind == "audio" {
                dirty_cue_dirs.insert(super::cue::rel_dir_key(&path));
                if let Some(id) = prior {
                    dirty_cue_dirs.insert(super::cue::rel_dir_key(&old[&id].path));
                }
            }
            pending.push(Change {
                path,
                kind,
                size,
                modified,
                hash,
                key,
                prior,
                #[cfg(feature = "stage1")]
                meta,
            });
        }
    }

    #[cfg(feature = "stage1")]
    let prepared_cues: Vec<PreparedCue> = {
        for prev in old.values().filter(|p| p.present && !seen.contains(&p.id)) {
            dirty_cue_dirs.insert(super::cue::rel_dir_key(&prev.path));
        }
        let mut out = Vec::new();
        for sc in &seen_cues {
            check_cancelled(control)?;
            let mut bytes = Vec::with_capacity(sc.size as usize);
            fs::File::open(&sc.full_path)?.take(512 * 1024 + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 != sc.size {
                return Err("CUE 文件正在写入，请稍后重试".into());
            }
            let fp = blake3::hash(&bytes).to_hex().to_string();
            let unchanged = old_cues.get(&sc.rel_path).is_some_and(|prev| {
                prev.present
                    && prev.size == sc.size
                    && prev.modified == sc.modified
                    && prev.fingerprint == fp
                    && !dirty_cue_dirs.contains(&super::cue::rel_dir_key(&sc.rel_path))
            });
            if unchanged {
                continue;
            }
            let parsed = super::cue::parse_cue_bytes(&bytes);
            if !parsed.tracks.is_empty() || old_cues.contains_key(&sc.rel_path) {
                out.push(PreparedCue {
                    rel_path: sc.rel_path.clone(),
                    size: sc.size,
                    modified: sc.modified.clone(),
                    fingerprint: fp,
                    parsed,
                });
            }
        }
        out
    };

    check_cancelled(control)?;
    before_commit()?;
    check_cancelled(control)?;

    if let Some(emit) = control.on_progress {
        emit(ScanProgressEvent {
            active: true,
            root_id: control.root_id,
            phase: "committing".into(),
            scanned: scanned_files,
            added: pending.len(),
            reused: stats.reused,
            current_path: String::new(),
        });
    }

    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    tx.execute("INSERT OR IGNORE INTO volume VALUES(?)", [volume])?;
    tx.execute(
        "UPDATE root SET online=0 WHERE mount=? AND volume<>?",
        params![mount, volume],
    )?;
    tx.execute(
        "INSERT INTO root(volume,relative,mount,online) VALUES(?,?,?,1)
  ON CONFLICT(volume,relative) DO UPDATE SET mount=excluded.mount, online=1",
        params![volume, relative, mount],
    )?;
    let root: i64 = tx.query_row(
        "SELECT id FROM root WHERE volume=? AND relative=?",
        params![volume, relative],
        |r| r.get(0),
    )?;

    #[cfg(feature = "stage1")]
    let mut touched_items: HashSet<i64> = HashSet::new();

    // Vacate all affected names before reassigning any, including rename cycles.
    for prev in old.values().filter(|p| p.present && !seen.contains(&p.id)) {
        tx.prepare_cached("UPDATE asset SET present=0 WHERE id=?")?
            .execute([prev.id])?;
    }
    for id in pending.iter().filter_map(|c| c.prior) {
        tx.prepare_cached("UPDATE asset SET present=0 WHERE id=?")?
            .execute([id])?;
    }

    #[cfg(feature = "stage1")]
    for (asset_id, meta) in &backfill_metas {
        index_metadata(&tx, root, *asset_id, &old[asset_id].path, meta.as_ref(), false)?;
        if meta.is_none() {
            continue;
        }
        let mut iq = tx.prepare_cached("SELECT item FROM item_asset WHERE asset=?")?;
        let ids: Vec<i64> = iq
            .query_map([asset_id], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        touched_items.extend(ids);
    }

    for Change {
        path,
        kind,
        size,
        modified,
        hash,
        key,
        prior,
        #[cfg(feature = "stage1")]
        meta,
    } in pending
    {
        if let Some(id) = prior {
            tx.prepare_cached("UPDATE asset SET path=?,kind=?,bytes=?,modified=?,fingerprint=?,file_key=?,present=1 WHERE id=?")?
                .execute(params![path, kind, size, modified, hash, key, id])?;
            #[cfg(feature = "stage1")]
            {
                index_metadata(&tx, root, id, &path, meta.as_ref(), true)?;
                let mut iq = tx.prepare_cached("SELECT item FROM item_asset WHERE asset=?")?;
                let ids: Vec<i64> = iq
                    .query_map([id], |r| r.get(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                touched_items.extend(ids);
            }
            if old[&id].path != path {
                stats.moved += 1;
            } else {
                stats.changed += 1;
            }
            continue;
        }
        tx.prepare_cached("INSERT INTO asset(root,path,kind,bytes,modified,fingerprint,file_key) VALUES(?,?,?,?,?,?,?)")?
            .execute(params![root, path, kind, size, modified, hash, key])?;
        let asset = tx.last_insert_rowid();
        tx.prepare_cached("INSERT INTO item DEFAULT VALUES")?
            .execute([])?;
        let item = tx.last_insert_rowid();
        tx.prepare_cached("INSERT INTO item_asset VALUES(?,?,'primary')")?
            .execute(params![item, asset])?;
        #[cfg(feature = "stage1")]
        {
            index_metadata(&tx, root, asset, &path, meta.as_ref(), false)?;
            touched_items.insert(item);
        }
        stats.added += 1;
    }

    #[cfg(feature = "stage1")]
    {
        // Mark missing CUE sheets; keep present=1 for unchanged ones that stayed on disk.
        let seen_cue_set: HashSet<String> = seen_cues.iter().map(|c| c.rel_path.clone()).collect();
        for (old_path, old_cue) in &old_cues {
            if !seen_cue_set.contains(old_path) {
                tx.prepare_cached("UPDATE cue_sheet SET present=0 WHERE id=?")?
                    .execute([old_cue.id])?;
                stats.changed += 1;
            }
        }

        // Group live audio assets in this root by relative directory key.
        let mut dir_audio: HashMap<String, Vec<(i64, String)>> = HashMap::new();
        {
            let mut aq = tx.prepare(
                "SELECT id, path FROM asset WHERE root=? AND kind='audio' AND present=1",
            )?;
            let mut arows = aq.query([root])?;
            while let Some(r) = arows.next()? {
                let aid: i64 = r.get(0)?;
                let apath: String = r.get(1)?;
                let dkey = super::cue::rel_dir_key(&apath);
                dir_audio.entry(dkey).or_default().push((aid, apath));
            }
        }

        // Reconcile prepared (new/changed/dirty) CUE sheets.
        for cue in &prepared_cues {
            // CUE-only changes must notify the watcher even if every audio
            // asset was reused. An empty replacement retires obsolete slices.
            stats.changed += 1;
            let dir_key = super::cue::rel_dir_key(&cue.rel_path);
            let Some(audio_list) = dir_audio.get(&dir_key) else {
                if let Some(old_c) = old_cues.get(&cue.rel_path) {
                    tx.execute("UPDATE cue_sheet SET present=0 WHERE id=?", [old_c.id])?;
                }
                continue;
            };

            let mut resolved = Vec::new();
            for trk in &cue.parsed.tracks {
                if let Some(asset_id) = super::cue::resolve_cue_file_ref(&trk.file_ref, audio_list) {
                    resolved.push((trk, asset_id));
                }
            }
            if resolved.is_empty() {
                if let Some(old_c) = old_cues.get(&cue.rel_path) {
                    tx.execute("UPDATE cue_sheet SET present=0 WHERE id=?", [old_c.id])?;
                }
                continue;
            }

            let cue_year = cue.parsed.year.or_else(|| {
                let first_asset = resolved[0].1;
                tx.query_row(
                    "SELECT year FROM asset_meta WHERE asset=?",
                    [first_asset],
                    |r| r.get::<_, Option<i64>>(0),
                )
                .ok()
                .flatten()
            });

            tx.execute(
                "INSERT INTO cue_sheet(root,path,bytes,modified,fingerprint,album_title,album_performer,year,present)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,1)
                 ON CONFLICT(root,path) WHERE present=1 DO UPDATE SET
                    bytes=excluded.bytes, modified=excluded.modified,
                    fingerprint=excluded.fingerprint, album_title=excluded.album_title,
                    album_performer=excluded.album_performer, year=excluded.year, present=1",
                params![
                    root,
                    cue.rel_path,
                    cue.size,
                    cue.modified,
                    cue.fingerprint,
                    cue.parsed.album_title,
                    cue.parsed.album_performer,
                    cue_year
                ],
            )?;
            let cue_id: i64 = tx.query_row(
                "SELECT id FROM cue_sheet WHERE root=? AND path=? AND present=1",
                params![root, cue.rel_path],
                |r| r.get(0),
            )?;

            let mut existing_slices: HashMap<i64, i64> = HashMap::new();
            {
                let mut sq = tx.prepare("SELECT track_no, item FROM item_slice WHERE cue_sheet=?")?;
                let mut srows = sq.query([cue_id])?;
                while let Some(r) = srows.next()? {
                    existing_slices.insert(r.get(0)?, r.get(1)?);
                }
            }

            let fallback_album = Path::new(&cue.rel_path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("CUE ALBUM");
            let album_title = cue.parsed.album_title.as_deref().unwrap_or(fallback_album);

            let mut keep_tracks: HashSet<i64> = HashSet::new();
            for (trk, asset_id) in resolved {
                keep_tracks.insert(trk.track_no);
                let item_id = if let Some(&existing_item) = existing_slices.get(&trk.track_no) {
                    tx.prepare_cached("DELETE FROM item_asset WHERE item=? AND role='primary'")?
                        .execute([existing_item])?;
                    tx.prepare_cached("INSERT OR IGNORE INTO item_asset VALUES(?,?,'primary')")?
                        .execute(params![existing_item, asset_id])?;
                    tx.prepare_cached(
                        "UPDATE item_slice SET title=?,artist=?,album=?,year=?,start_ticks=?,end_ticks=?,timebase_den=?,rg_track_gain=?,rg_track_peak=?
                         WHERE item=?",
                    )?
                    .execute(params![
                        trk.title,
                        trk.artist,
                        album_title,
                        cue_year,
                        trk.start_ticks,
                        trk.end_ticks,
                        trk.timebase_den,
                        trk.rg_track_gain,
                        trk.rg_track_peak,
                        existing_item
                    ])?;
                    existing_item
                } else {
                    tx.prepare_cached("INSERT INTO item DEFAULT VALUES")?.execute([])?;
                    let new_item = tx.last_insert_rowid();
                    tx.prepare_cached("INSERT INTO item_asset VALUES(?,?,'primary')")?
                        .execute(params![new_item, asset_id])?;
                    tx.prepare_cached(
                        "INSERT INTO item_slice(item,cue_sheet,track_no,title,artist,album,year,start_ticks,end_ticks,timebase_den,rg_track_gain,rg_track_peak)
                         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                    )?
                    .execute(params![
                        new_item,
                        cue_id,
                        trk.track_no,
                        trk.title,
                        trk.artist,
                        album_title,
                        cue_year,
                        trk.start_ticks,
                        trk.end_ticks,
                        trk.timebase_den,
                        trk.rg_track_gain,
                        trk.rg_track_peak
                    ])?;
                    new_item
                };
                touched_items.insert(item_id);
            }

            let removed_items: Vec<i64> = existing_slices
                .into_iter()
                .filter_map(|(tno, iid)| (!keep_tracks.contains(&tno)).then_some(iid))
                .collect();
            delete_items_cascade(&tx, &removed_items)?;
        }

        // Remove absent CUE sheets and any orphaned slice items belonging to them.
        let dead_cue_items: Vec<i64> = {
            let mut dq = tx.prepare(
                "SELECT s.item FROM item_slice s
                 JOIN cue_sheet c ON c.id=s.cue_sheet
                 WHERE c.root=? AND c.present=0",
            )?;
            let out = dq
                .query_map([root], |r| r.get(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            out
        };
        delete_items_cascade(&tx, &dead_cue_items)?;
        tx.execute("DELETE FROM cue_sheet WHERE root=? AND present=0", [root])?;

        // Reconcile cue_backing vs primary role on non-slice whole-file audio items in this root.
        let backed_assets: HashSet<i64> = {
            let mut bq = tx.prepare(
                "SELECT DISTINCT x.asset
                 FROM item_slice s
                 JOIN item_asset x ON x.item=s.item AND x.role='primary'
                 JOIN cue_sheet c ON c.id=s.cue_sheet
                 WHERE c.root=? AND c.present=1",
            )?;
            let set = bq
                .query_map([root], |r| r.get(0))?
                .collect::<rusqlite::Result<HashSet<i64>>>()?;
            set
        };

        let mut whole_audio_items: Vec<(i64, i64, String)> = Vec::new();
        {
            let mut wq = tx.prepare(
                "SELECT x.item, x.asset, x.role
                 FROM item_asset x
                 JOIN asset a ON a.id=x.asset
                 WHERE a.root=? AND a.kind='audio'
                   AND NOT EXISTS(SELECT 1 FROM item_slice s WHERE s.item=x.item)",
            )?;
            let mut wrows = wq.query([root])?;
            while let Some(r) = wrows.next()? {
                whole_audio_items.push((r.get(0)?, r.get(1)?, r.get(2)?));
            }
        }
        for (w_item, w_asset, w_role) in whole_audio_items {
            let should_back = backed_assets.contains(&w_asset);
            if should_back && w_role == "primary" {
                tx.prepare_cached("UPDATE item_asset SET role='cue_backing' WHERE item=? AND asset=?")?
                    .execute(params![w_item, w_asset])?;
                touched_items.insert(w_item);
            } else if !should_back && w_role == "cue_backing" {
                tx.prepare_cached("UPDATE item_asset SET role='primary' WHERE item=? AND asset=?")?
                    .execute(params![w_item, w_asset])?;
                touched_items.insert(w_item);
            }
        }

        for item_id in touched_items {
            refresh_item_search(&tx, item_id)?;
        }
    }

    stats.missing = tx.query_row(
        "SELECT count(*) FROM asset WHERE root=? AND present=0",
        [root],
        |r| r.get(0),
    )?;
    tx.commit()?;
    stats.elapsed = start.elapsed().as_millis();

    if let Some(emit) = control.on_progress {
        emit(ScanProgressEvent {
            active: false,
            root_id: Some(root),
            phase: "done".into(),
            scanned: scanned_files,
            added: stats.added,
            reused: stats.reused,
            current_path: String::new(),
        });
    }

    Ok(stats)
}
