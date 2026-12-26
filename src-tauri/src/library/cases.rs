use super::*;
use crate::{ipc_types::PlaybackSlice, media};
use rusqlite::TransactionBehavior;
use serde::Deserialize;
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CaseDraft {
    case_id: Option<String>,
    title: String,
    item_ids: Vec<String>,
    case_style: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CaseSummary {
    case_id: String,
    title: String,
    archive_no: String,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    cover_url: Option<String>,
    item_count: usize,
    picked_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    year: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    subtitle: Option<String>,
    online: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    case_style: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VisualItem {
    item_id: String,
    title: String,
    kind: String,
    url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    thumb_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview_url: Option<String>,
    online: bool,
    picked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    mime: Option<&'static str>,
    bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<i64>,
}

fn visual_urls(kind: &str, grant: &Option<(String, &'static str)>) -> (String, Option<String>, Option<String>) {
    match grant {
        Some((url, mime)) if kind == "photo" => (
            if media::camera_preview(mime) { format!("{url}?view=photo") } else { url.clone() },
            Some(media::thumb_url(url, media::thumbs::THUMB_SMALL_PX)),
            Some(media::thumb_url(url, media::thumbs::THUMB_PREVIEW_PX)),
        ),
        Some((url, _)) if kind == "video" => (
            url.clone(),
            Some(media::thumb_url(url, media::thumbs::THUMB_SMALL_PX)),
            None,
        ),
        Some((url, _)) => (url.clone(), None, None),
        None => (String::new(), None, None),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Resume {
    item_id: String,
    position_us: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CaseDetail {
    summary: CaseSummary,
    item_ids: Vec<String>,
    audio_slices: Vec<PlaybackSlice>,
    visual_items: Vec<VisualItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resume: Option<Resume>,
}

struct RootChecker {
    verified: HashMap<i64, bool>,
}

impl RootChecker {
    fn new() -> Self {
        Self {
            verified: HashMap::new(),
        }
    }

    fn is_valid(&mut self, root_id: i64, root: &Path, expected_vol: &str, expected_rel: &str) -> bool {
        if let Some(&ok) = self.verified.get(&root_id) {
            return ok;
        }
        let ok = scan::location(root)
            .map(|(vol, rel)| vol == expected_vol && rel == expected_rel)
            .unwrap_or(false);
        self.verified.insert(root_id, ok);
        ok
    }
}

struct FolderRow {
    item: i64,
    picked: bool,
    kind: String,
    path: String,
    directory: String,
    folder: String,
    bytes: u64,
    file_key: Option<String>,
    fingerprint: String,
    root_id: i64,
    mount: String,
    volume: String,
    relative: String,
    available: bool,
    start_ticks: u64,
    end_ticks: Option<u64>,
    timebase_den: u32,
    is_cue_slice: bool,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    album_artist: Option<String>,
    track_no: Option<i64>,
    disc_no: Option<i64>,
    year: Option<i64>,
    duration_us: Option<i64>,
    sample_rate: Option<i64>,
    bit_depth: Option<i64>,
    rg_track_gain: Option<f64>,
    rg_track_peak: Option<f64>,
    rg_album_gain: Option<f64>,
    rg_album_peak: Option<f64>,
    camera_model: Option<String>,
    width: Option<i64>,
    height: Option<i64>,
    art_key: Option<String>,
    modified: String,
}

pub(super) fn compute_slice_duration_us(
    is_cue: bool,
    start_ticks: u64,
    end_ticks: Option<u64>,
    timebase_den: u32,
    asset_duration_us: Option<i64>,
) -> Option<u64> {
    if is_cue && timebase_den > 0 {
        if let Some(end_t) = end_ticks {
            let val = (end_t.saturating_sub(start_ticks) as u128 * 1_000_000u128)
                / timebase_den as u128;
            return Some(u64::try_from(val).unwrap_or(u64::MAX));
        }
        if let Some(tot) = asset_duration_us.filter(|&d| d > 0) {
            let start_us =
                (start_ticks as u128 * 1_000_000u128) / timebase_den as u128;
            return Some((tot as u64).saturating_sub(u64::try_from(start_us).unwrap_or(u64::MAX)));
        }
        return None;
    }
    asset_duration_us.filter(|&d| d > 0).map(|d| d as u64)
}

fn id(value: &str) -> Result<i64> {
    let n = value.parse::<i64>()?;
    if n < 1 || n.to_string() != value {
        return Err("无效的媒体或档案盒编号".into());
    }
    Ok(n)
}

pub(super) fn is_disc_dir(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    for prefix in ["disc", "disk", "cd"] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let trimmed =
                rest.trim_start_matches(|c: char| c == ' ' || c == '-' || c == '_' || c == '.');
            if trimmed.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                return true;
            }
        }
    }
    false
}

pub(super) fn folder_group_key(rel_path: &str) -> String {
    let norm = rel_path.replace('\\', "/");
    let Some((parent, _file)) = norm.rsplit_once('/') else {
        return String::new();
    };
    if let Some((outer, leaf)) = parent.rsplit_once('/') {
        if is_disc_dir(leaf) {
            return outer.to_owned();
        }
    } else if is_disc_dir(parent) {
        return String::new();
    }
    parent.to_owned()
}

pub(super) fn natural_cmp(a: &str, b: &str) -> Ordering {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let mut ia = 0usize;
    let mut ib = 0usize;
    while ia < ab.len() && ib < bb.len() {
        let ca = ab[ia];
        let cb = bb[ib];
        if ca.is_ascii_digit() && cb.is_ascii_digit() {
            let sa = ia;
            while ia < ab.len() && ab[ia].is_ascii_digit() {
                ia += 1;
            }
            let sb = ib;
            while ib < bb.len() && bb[ib].is_ascii_digit() {
                ib += 1;
            }
            let na = &ab[sa..ia];
            let nb = &bb[sb..ib];
            let za = na.iter().position(|&c| c != b'0').unwrap_or(na.len());
            let zb = nb.iter().position(|&c| c != b'0').unwrap_or(nb.len());
            let ord = (na.len() - za)
                .cmp(&(nb.len() - zb))
                .then_with(|| na[za..].cmp(&nb[zb..]))
                .then_with(|| na.len().cmp(&nb.len()));
            if ord != Ordering::Equal {
                return ord;
            }
        } else {
            let ord = ca.to_ascii_lowercase().cmp(&cb.to_ascii_lowercase());
            if ord != Ordering::Equal {
                return ord;
            }
            ia += 1;
            ib += 1;
        }
    }
    ab.len().cmp(&bb.len()).then_with(|| a.cmp(b))
}

fn is_cover_image_stem(rel_path: &str) -> bool {
    let stem = Path::new(rel_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    matches!(
        stem.as_str(),
        "cover" | "folder" | "front" | "album" | "artwork"
    )
}

fn folder_title(group_dir: &str, root_mount: &str) -> String {
    if !group_dir.is_empty() {
        if let Some(last) = group_dir.rsplit('/').find(|s| !s.is_empty()) {
            return last.to_owned();
        }
    }
    Path::new(root_mount)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(root_mount)
        .to_owned()
}

// This rebuildable index is deliberately independent of the v5 user data.
// Older applications can still write the database. The trigger invalidates
// stale keys and the next open backfills missing folders without reading media.
pub(super) fn ensure_catalog(db: &Connection) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS resume_item ON case_resume(item);
         CREATE TABLE IF NOT EXISTS asset_catalog(
             asset INTEGER PRIMARY KEY REFERENCES asset(id) ON DELETE CASCADE,
             root INTEGER NOT NULL, folder TEXT NOT NULL, art_key TEXT
         );
         CREATE INDEX IF NOT EXISTS catalog_folder ON asset_catalog(root,folder);
         CREATE TRIGGER IF NOT EXISTS catalog_changed AFTER UPDATE OF path,root,fingerprint,modified ON asset
         WHEN old.path<>new.path OR old.root<>new.root OR old.fingerprint<>new.fingerprint OR old.modified<>new.modified
         BEGIN DELETE FROM asset_catalog WHERE asset=new.id; END;",
    )?;
    {
        let mut missing = tx.prepare(
            "SELECT id,root,path FROM asset a
             WHERE NOT EXISTS(SELECT 1 FROM asset_catalog c WHERE c.asset=a.id)",
        )?;
        let mut rows = missing.query([])?;
        let mut put = tx.prepare(
            "INSERT INTO asset_catalog(asset,root,folder) VALUES(?,?,?)",
        )?;
        while let Some(row) = rows.next()? {
            put.execute(params![
                row.get::<_, i64>(0)?, row.get::<_, i64>(1)?,
                folder_group_key(row.get_ref(2)?.as_str()?),
            ])?;
        }
    }
    tx.commit()?;
    Ok(())
}

fn cover_cache_dir(db_path: &Path) -> PathBuf {
    db_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("covers")
}

fn save(db: &mut Connection, draft: CaseDraft) -> Result<i64> {
    let title = draft.title.trim();
    if title.is_empty() || draft.item_ids.is_empty() {
        return Err("请输入标题并选择媒体".into());
    }
    if !matches!(draft.case_style.as_deref(), None | Some("rhine" | "lab")) {
        return Err("未知档案盒样式".into());
    }
    let mut seen = HashSet::new();
    let items = draft
        .item_ids
        .iter()
        .map(|s| id(s))
        .collect::<Result<Vec<_>>>()?;
    if !items.iter().all(|i| seen.insert(*i)) {
        return Err("档案盒内媒体不能重复".into());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let case = if let Some(key) = draft.case_id {
        let case = id(&key)?;
        if case == 1
            || tx.execute(
                "UPDATE media_case SET title=?, case_style=? WHERE id=?",
                params![title, draft.case_style, case],
            )? != 1
        {
            return Err("档案盒不存在或为只读精选集".into());
        }
        case
    } else {
        tx.execute(
            "INSERT INTO media_case(title,case_style) VALUES(?,?)",
            params![title, draft.case_style],
        )?;
        tx.last_insert_rowid()
    };
    // Upsert retained members in place so reordering a track keeps its bookmark.
    tx.execute("UPDATE member SET sort_key=-1 WHERE case_id=?", [case])?;
    {
        let mut put = tx.prepare(
            "INSERT INTO member(case_id,item,sort_key)
             SELECT ?1,?2,?3 WHERE EXISTS(
                 SELECT 1 FROM item_asset WHERE item=?2 AND role='primary')
             ON CONFLICT(case_id,item) DO UPDATE SET sort_key=excluded.sort_key",
        )?;
        for (order, item) in items.iter().enumerate() {
            if put.execute(params![case, item, order])? != 1 {
                return Err("所选媒体已不在库中".into());
            }
        }
    }
    tx.execute("DELETE FROM member WHERE case_id=? AND sort_key=-1", [case])?;
    tx.commit()?;
    Ok(case)
}

fn delete_case(db: &mut Connection, case_id: i64) -> Result<()> {
    if case_id <= 1 {
        return Err("系统精选集不可删除".into());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute("DELETE FROM case_resume WHERE case_id=?", [case_id])?;
    tx.execute("DELETE FROM exclusion WHERE case_id=?", [case_id])?;
    tx.execute("DELETE FROM member WHERE case_id=?", [case_id])?;
    if tx.execute("DELETE FROM media_case WHERE id=?", [case_id])? != 1 {
        return Err("档案盒不存在或已删除".into());
    }
    tx.commit()?;
    Ok(())
}

fn save_resume(db: &Connection, case: i64, item: i64, position_us: u64) -> Result<()> {
    if position_us > (1 << 53) - 1 {
        return Err("续播位置超出有效范围".into());
    }
    if db.execute(
        "INSERT INTO case_resume(case_id,item,position_us)
         SELECT ?1,?2,?3 WHERE EXISTS(
             SELECT 1 FROM member m JOIN item_asset x ON x.item=m.item AND x.role='primary'
             JOIN asset a ON a.id=x.asset WHERE m.case_id=?1 AND m.item=?2 AND a.kind='audio')
         ON CONFLICT(case_id) DO UPDATE SET item=excluded.item, position_us=excluded.position_us",
        params![case, item, position_us],
    )? != 1
    {
        return Err("档案盒内找不到该音轨".into());
    }
    Ok(())
}

// Resolve from the indexed root only. An unplug, path replacement, or rejected
// format makes this one member unavailable, without losing its place in the box.
fn verified_file_cached(
    checker: &mut RootChecker,
    root_id: i64,
    root: &Path,
    volume: &str,
    relative: &str,
    path: &Path,
    key: Option<&str>,
    hash: &str,
) -> Result<(PathBuf, fs::File)> {
    if !checker.is_valid(root_id, root, volume, relative) {
        return Err("卷已更换".into());
    }
    let full = media::checked_path(root, path)?;
    let mut file = fs::File::open(&full)?;
    if !scan::matches_index(&mut file, key, hash)? {
        return Err("文件已替换，请重新扫描".into());
    }
    Ok((full, file))
}

fn verify_row(
    checker: &mut RootChecker,
    row: &rusqlite::Row<'_>,
    root: &Path,
    path: &Path,
) -> Result<(PathBuf, fs::File)> {
    let root_id: i64 = row.get("root_id")?;
    let volume: String = row.get("volume")?;
    let relative: String = row.get("relative")?;
    let key: Option<String> = row.get("file_key")?;
    let hash: String = row.get("fingerprint")?;
    verified_file_cached(checker, root_id, root, &volume, &relative, path, key.as_deref(), &hash)
}

// One ordered snapshot supplies both views. Listing opens only prospective cover
// photos. A detail request also resolves the actual playback queue and visuals.
fn read_cases(
    db: &Connection,
    media: &media::Library,
    cover_dir: &Path,
    case: Option<i64>,
    detail: bool,
) -> Result<Vec<CaseDetail>> {
    let filter = if case.is_some() {
        "WHERE m.case_id=?1"
    } else {
        ""
    };
    let mut query = db.prepare(&format!(
        "SELECT c.id AS case_id,c.title,c.case_style,m.item,p.item IS NOT NULL AS picked,
                a.kind,a.path,a.bytes,a.file_key,a.fingerprint,r.id AS root_id,r.mount,r.volume,r.relative,
                a.present AND r.online AS available,b.item AS resume_item,b.position_us,
                coalesce(s.start_ticks, 0) AS start_ticks,
                s.end_ticks AS end_ticks,
                coalesce(s.timebase_den, 1000000) AS timebase_den,
                s.item IS NOT NULL AS is_cue_slice,
                coalesce(s.title, am.title) AS meta_title,
                coalesce(s.artist, am.artist) AS meta_artist,
                coalesce(s.album, am.album) AS meta_album,
                am.album_artist AS meta_album_artist,
                coalesce(s.track_no, am.track_no) AS meta_track_no,
                coalesce(s.year, am.year) AS meta_year,
                am.duration_us AS meta_duration_us,
                am.sample_rate AS meta_sample_rate,
                am.bit_depth AS meta_bit_depth,
                coalesce(s.rg_track_gain, am.rg_track_gain) AS rg_track_gain,
                coalesce(s.rg_track_peak, am.rg_track_peak) AS rg_track_peak,
                am.rg_album_gain AS rg_album_gain,
                am.rg_album_peak AS rg_album_peak,
                am.camera_model AS camera_model,
                am.width AS meta_width,
                am.height AS meta_height, ac.art_key, a.modified
         FROM member m JOIN media_case c ON c.id=m.case_id
         JOIN item_asset x ON x.item=m.item AND x.role='primary'
         JOIN asset a ON a.id=x.asset JOIN root r ON r.id=a.root
         LEFT JOIN asset_catalog ac ON ac.asset=a.id
         LEFT JOIN asset_meta am ON am.asset=a.id
         LEFT JOIN item_slice s ON s.item=m.item
         LEFT JOIN member p ON p.case_id=1 AND p.item=m.item
         LEFT JOIN case_resume b ON b.case_id=c.id
         {filter}
         ORDER BY m.case_id, CASE WHEN m.case_id=1 THEN -m.sort_key ELSE m.sort_key END, m.item"
    ))?;
    let mut rows = query.query(rusqlite::params_from_iter(case))?;
    let mut cases = Vec::<CaseDetail>::new();
    let mut current = None;
    let mut fallback_video_cover: Option<String> = None;
    let mut fallback_audio_cover: Option<String> = None;
    let mut checker = RootChecker::new();
    while let Some(row) = rows.next()? {
        let case: i64 = row.get("case_id")?;
        let kind: String = row.get("kind")?;
        if current != Some(case) {
            if let Some(prev) = cases.last_mut() {
                if prev.summary.cover_url.is_none() {
                    prev.summary.cover_url = fallback_video_cover
                        .take()
                        .or_else(|| fallback_audio_cover.take());
                }
            }
            fallback_video_cover = None;
            fallback_audio_cover = None;
            current = Some(case);
            let resume = match row.get::<_, Option<i64>>("resume_item")? {
                Some(item) => Some(Resume {
                    item_id: item.to_string(),
                    position_us: row.get("position_us")?,
                }),
                None => None,
            };
            cases.push(CaseDetail {
                summary: CaseSummary {
                    case_id: case.to_string(),
                    title: row.get("title")?,
                    archive_no: format!("RH-{case:06}"),
                    kind: kind.clone(),
                    case_style: row.get("case_style")?,
                    cover_url: None,
                    item_count: 0,
                    picked_count: 0,
                    year: None,
                    artist: None,
                    subtitle: None,
                    online: false,
                },
                item_ids: Vec::new(),
                audio_slices: Vec::new(),
                visual_items: Vec::new(),
                resume,
            });
        }
        let entry = cases.last_mut().unwrap();
        let summary = &mut entry.summary;
        summary.item_count += 1;
        summary.picked_count += usize::from(row.get::<_, bool>("picked")?);
        if summary.kind != kind && summary.kind != "mixed" {
            summary.kind = "mixed".into();
        }
        let meta_year: Option<i64> = row.get("meta_year")?;
        if summary.year.is_none() && meta_year.is_some() {
            summary.year = meta_year;
        }
        let meta_artist: Option<String> = row.get("meta_artist")?;
        let meta_album_artist: Option<String> = row.get("meta_album_artist")?;
        let camera_model: Option<String> = row.get("camera_model")?;
        if summary.artist.is_none() {
            summary.artist = meta_album_artist
                .clone()
                .or_else(|| meta_artist.clone())
                .or_else(|| camera_model.clone());
        }
        let meta_album: Option<String> = row.get("meta_album")?;
        if summary.subtitle.is_none() {
            summary.subtitle = match (&summary.artist, &meta_album) {
                (Some(art), Some(alb)) => Some(format!("{art} · {alb}")),
                (Some(art), None) => Some(art.clone()),
                (None, Some(alb)) => Some(alb.clone()),
                _ => None,
            };
        }
        let available: bool = row.get("available")?;
        if !detail {
            summary.online |= available;
            if !available || summary.cover_url.is_some() {
                continue;
            }
            if kind == "video" && fallback_video_cover.is_some() {
                continue;
            }
            if kind == "audio" && (fallback_video_cover.is_some() || fallback_audio_cover.is_some()) {
                continue;
            }
            if kind == "audio" {
                let key: Option<String> = row.get("art_key")?;
                if key.as_deref() != Some("") {
                    fallback_audio_cover = media.listed_cover(ListedCover {
                        root: PathBuf::from(row.get::<_, String>("mount")?),
                        volume: row.get("volume")?,
                        relative: row.get("relative")?,
                        path: PathBuf::from(row.get::<_, String>("path")?),
                        file_key: row.get("file_key")?,
                        fingerprint: row.get("fingerprint")?,
                        modified: row.get("modified")?,
                        audio: Some((cover_dir.to_owned(), key)),
                        fallback: None,
                    });
                }
                continue;
            }
        }
        let item_id = row.get::<_, i64>("item")?.to_string();
        if detail {
            entry.item_ids.push(item_id.clone());
        }
        let root = PathBuf::from(row.get::<_, String>("mount")?);
        let path = PathBuf::from(row.get::<_, String>("path")?);
        let fingerprint: String = row.get("fingerprint")?;
        let source = if available {
            verify_row(&mut checker, row, &root, &path).ok()
        } else {
            None
        };
        if kind == "audio" {
            if let Some((full, _)) = source {
                if summary.cover_url.is_none()
                    && fallback_video_cover.is_none()
                    && fallback_audio_cover.is_none()
                {
                    if let Some(cpath) =
                        covers::extract_audio_cover_cached(cover_dir, &full, &fingerprint)
                    {
                        if let Ok((u, _)) = media.authorize_cached_cover(&cpath) {
                            fallback_audio_cover =
                                Some(media::thumb_url(&u, media::thumbs::THUMB_COVER_PX));
                        }
                    }
                }
                if detail {
                    let start_ticks = row.get::<_, i64>("start_ticks")?.max(0) as u64;
                    let end_ticks = row
                        .get::<_, Option<i64>>("end_ticks")?
                        .and_then(|v| (v > 0).then_some(v as u64));
                    let timebase_den = row.get::<_, i64>("timebase_den")?.max(1) as u32;
                    let is_cue_slice: bool = row.get("is_cue_slice")?;
                    let meta_title: Option<String> = row.get("meta_title")?;
                    let meta_track_no: Option<i64> = row.get("meta_track_no")?;
                    let meta_duration_us: Option<i64> = row.get("meta_duration_us")?;
                    let meta_sample_rate: Option<i64> = row.get("meta_sample_rate")?;
                    let meta_bit_depth: Option<i64> = row.get("meta_bit_depth")?;
                    let rg_track_gain: Option<f64> = row.get("rg_track_gain")?;
                    let rg_track_peak: Option<f64> = row.get("rg_track_peak")?;
                    let rg_album_gain: Option<f64> = row.get("rg_album_gain")?;
                    let rg_album_peak: Option<f64> = row.get("rg_album_peak")?;
                    entry.audio_slices.push(PlaybackSlice {
                        item_id,
                        asset_path: full.to_str().ok_or("无效媒体路径")?.into(),
                        start_ticks,
                        end_ticks,
                        timebase_den,
                        title: meta_title,
                        artist: meta_artist.or(meta_album_artist),
                        album: meta_album,
                        track_no: meta_track_no,
                        year: meta_year,
                        duration_us: compute_slice_duration_us(
                            is_cue_slice,
                            start_ticks,
                            end_ticks,
                            timebase_den,
                            meta_duration_us,
                        ),
                        sample_rate: meta_sample_rate.and_then(|v| u32::try_from(v).ok()),
                        bit_depth: meta_bit_depth.and_then(|v| u16::try_from(v).ok()),
                        replay_gain_track_db: rg_track_gain.map(|v| v as f32),
                        replay_gain_track_peak: rg_track_peak.map(|v| v as f32),
                        replay_gain_album_db: rg_album_gain.map(|v| v as f32),
                        replay_gain_album_peak: rg_album_peak.map(|v| v as f32),
                    });
                }
                summary.online = true;
            }
            continue;
        }
        let grant = source.and_then(|(_, file)| media.authorize_file(&root, &path, &file).ok());
        if let Some((url, _)) = &grant {
            summary.online = true;
            if kind == "photo" && summary.cover_url.is_none() {
                summary.cover_url = Some(media::thumb_url(url, media::thumbs::THUMB_COVER_PX));
            } else if kind == "video" && fallback_video_cover.is_none() {
                fallback_video_cover = Some(media::thumb_url(url, media::thumbs::THUMB_COVER_PX));
            }
        }
        if detail {
            let (url, thumb_url, preview_url) = visual_urls(&kind, &grant);
            entry.visual_items.push(VisualItem {
                item_id,
                title: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                kind,
                online: grant.is_some(),
                picked: row.get::<_, bool>("picked")?,
                mime: grant.as_ref().map(|(_, mime)| *mime),
                url,
                thumb_url,
                preview_url,
                bytes: row.get("bytes")?,
                width: row.get("meta_width")?,
                height: row.get("meta_height")?,
            });
        }
    }
    if let Some(last) = cases.last_mut() {
        if last.summary.cover_url.is_none() {
            last.summary.cover_url = fallback_video_cover
                .take()
                .or_else(|| fallback_audio_cover.take());
        }
    }
    Ok(cases)
}

// Keep one projection for the folder and single-object views. Positional
// fields avoid repeated column-name scans on every item in a large library.
const INDEXED_ROWS: &str =
    "SELECT x.item, p.item IS NOT NULL, a.kind, a.path, a.bytes, a.file_key, a.fingerprint,
            r.id, r.mount, r.volume, r.relative, a.present AND r.online,
            coalesce(s.start_ticks,0), s.end_ticks, coalesce(s.timebase_den,1000000), s.item IS NOT NULL,
            coalesce(s.title,am.title), coalesce(s.artist,am.artist), coalesce(s.album,am.album),
            am.album_artist, coalesce(s.track_no,am.track_no), am.disc_no, coalesce(s.year,am.year),
            am.duration_us, am.sample_rate, am.bit_depth, coalesce(s.rg_track_gain,am.rg_track_gain),
            coalesce(s.rg_track_peak,am.rg_track_peak), am.rg_album_gain, am.rg_album_peak,
            am.camera_model, am.width, am.height, ac.art_key, a.modified, ac.folder
     FROM item_asset x
     JOIN asset a ON a.id=x.asset
     JOIN root r ON r.id=a.root
     JOIN asset_catalog ac ON ac.asset=a.id
     LEFT JOIN asset_meta am ON am.asset=a.id
     LEFT JOIN item_slice s ON s.item=x.item
     LEFT JOIN member p ON p.case_id=1 AND p.item=x.item
     WHERE x.role='primary'";

fn indexed_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<FolderRow> {
    let path: String = row.get(3)?;
    Ok(FolderRow {
        item: row.get(0)?,
        picked: row.get(1)?,
        kind: row.get(2)?,
        directory: cue::rel_dir_key(&path),
        path,
        folder: row.get(35)?,
        bytes: row.get(4)?,
        file_key: row.get(5)?,
        fingerprint: row.get(6)?,
        root_id: row.get(7)?,
        mount: row.get(8)?,
        volume: row.get(9)?,
        relative: row.get(10)?,
        available: row.get(11)?,
        start_ticks: row.get(12)?,
        end_ticks: row.get(13)?,
        timebase_den: row.get(14)?,
        is_cue_slice: row.get(15)?,
        title: row.get(16)?,
        artist: row.get(17)?,
        album: row.get(18)?,
        album_artist: row.get(19)?,
        track_no: row.get(20)?,
        disc_no: row.get(21)?,
        year: row.get(22)?,
        duration_us: row.get(23)?,
        sample_rate: row.get(24)?,
        bit_depth: row.get(25)?,
        rg_track_gain: row.get(26)?,
        rg_track_peak: row.get(27)?,
        rg_album_gain: row.get(28)?,
        rg_album_peak: row.get(29)?,
        camera_model: row.get(30)?,
        width: row.get(31)?,
        height: row.get(32)?,
        art_key: row.get(33)?,
        modified: row.get(34)?,
    })
}

// A directory detail query reads full metadata for that folder only. Count
// preceding groups using just the covering index so ALB numbers stay stable.
fn folder_ordinal(db: &Connection, root: i64, key: &str, title: &str) -> Result<usize> {
    let mut q = db.prepare(
        "SELECT f.root,f.folder,r.mount FROM
         (SELECT DISTINCT root,folder FROM asset_catalog) f JOIN root r ON r.id=f.root",
    )?;
    let mut rows = q.query([])?;
    let mut ordinal = 1;
    while let Some(row) = rows.next()? {
        let other_root: i64 = row.get(0)?;
        let other_key = row.get_ref(1)?.as_str()?;
        let other_title = folder_title(other_key, row.get_ref(2)?.as_str()?);
        if natural_cmp(&other_title, title)
            .then_with(|| (other_root, other_key).cmp(&(root, key)))
            .is_lt()
        {
            ordinal += 1;
        }
    }
    Ok(ordinal)
}

fn read_folder_cases(
    db: &Connection,
    media: &media::Library,
    cover_dir: &Path,
    target_dir: Option<(i64, &str)>,
    detail: bool,
) -> Result<Vec<CaseDetail>> {
    let sql = if target_dir.is_some() {
        format!("{INDEXED_ROWS} AND ac.root=?1 AND ac.folder=?2")
    } else {
        INDEXED_ROWS.to_owned()
    };
    let mut query = db.prepare(&sql)?;
    let mut rows = match target_dir {
        Some((root, key)) => query.query(params![root, key])?,
        None => query.query([])?,
    };
    let mut groups: BTreeMap<(i64, String), Vec<FolderRow>> = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let mut item = indexed_row(row)?;
        let key = (item.root_id, std::mem::take(&mut item.folder));
        groups.entry(key).or_default().push(item);
    }

    let mut sortable: Vec<((i64, String), String, Vec<FolderRow>)> = groups
        .into_iter()
        .filter_map(|((root_id, gkey), mut items)| {
            let first = items.first()?;
            let title = folder_title(&gkey, &first.mount);
            items.sort_by(|a, b| {
                natural_cmp(&a.directory, &b.directory)
                    .then_with(|| a.disc_no.unwrap_or(i64::MAX).cmp(&b.disc_no.unwrap_or(i64::MAX)))
                    .then_with(|| a.track_no.unwrap_or(i64::MAX).cmp(&b.track_no.unwrap_or(i64::MAX)))
                    .then_with(|| a.start_ticks.cmp(&b.start_ticks))
                    .then_with(|| natural_cmp(&a.path, &b.path))
                    .then_with(|| a.item.cmp(&b.item))
            });
            Some(((root_id, gkey), title, items))
        })
        .collect();
    sortable.sort_by(|a, b| natural_cmp(&a.1, &b.1).then_with(|| a.0.cmp(&b.0)));

    let mut checker = RootChecker::new();
    let mut result = Vec::with_capacity(sortable.len());

    for (idx, ((root_id, gkey), title, items)) in sortable.into_iter().enumerate() {
        let ordinal = if target_dir.is_some() {
            folder_ordinal(db, root_id, &gkey, &title)?
        } else {
            idx + 1
        };
        let mut has_audio = false;
        let mut has_video = false;
        let mut has_photo = false;
        let mut has_non_cover_photo = false;
        let mut online_any = false;
        let mut picked_count = 0usize;

        let mut summary_year: Option<i64> = None;
        let mut summary_artist: Option<String> = None;
        let mut summary_album: Option<String> = None;
        for row in &items {
            online_any |= row.available;
            picked_count += usize::from(row.picked);
            if summary_year.is_none() && row.year.is_some() {
                summary_year = row.year;
            }
            if summary_artist.is_none() {
                summary_artist = row
                    .album_artist
                    .clone()
                    .or_else(|| row.artist.clone())
                    .or_else(|| row.camera_model.clone());
            }
            if summary_album.is_none() && row.album.is_some() {
                summary_album = row.album.clone();
            }
            match row.kind.as_str() {
                "audio" => has_audio = true,
                "video" => has_video = true,
                "photo" => {
                    has_photo = true;
                    if !is_cover_image_stem(&row.path) {
                        has_non_cover_photo = true;
                    }
                }
                _ => {}
            }
        }

        let case_kind = if has_audio && !has_video && !has_non_cover_photo {
            "audio"
        } else if has_audio && !has_video && !has_photo {
            "audio"
        } else if has_photo && !has_audio && !has_video {
            "photo"
        } else if has_video && !has_audio && !has_photo {
            "video"
        } else {
            "mixed"
        }
        .to_owned();

        let summary_subtitle = match (&summary_artist, &summary_album) {
            (Some(art), Some(alb)) => Some(format!("{art} · {alb}")),
            (Some(art), None) => Some(art.clone()),
            (None, Some(alb)) => Some(alb.clone()),
            _ => None,
        };
        let mut summary = CaseSummary {
            case_id: format!("dir:{root_id}:{gkey}"),
            title,
            archive_no: format!("ALB-{ordinal:04}"),
            kind: case_kind,
            cover_url: None,
            item_count: items.len(),
            picked_count,
            year: summary_year,
            artist: summary_artist,
            subtitle: summary_subtitle,
            online: if detail { false } else { online_any },
            case_style: None,
        };

        let mut entry = CaseDetail {
            summary: summary.clone(),
            item_ids: Vec::new(),
            audio_slices: Vec::new(),
            visual_items: Vec::new(),
            resume: None,
        };

        let mut first_cover_candidate_idx: Option<usize> = None;
        let mut first_photo_idx: Option<usize> = None;
        let mut first_video_idx: Option<usize> = None;
        let mut first_audio_idx: Option<usize> = None;

        for (r_idx, r) in items.iter().enumerate() {
            if !r.available {
                continue;
            }
            if r.kind == "photo" {
                if first_photo_idx.is_none() {
                    first_photo_idx = Some(r_idx);
                }
                if first_cover_candidate_idx.is_none() && is_cover_image_stem(&r.path) {
                    first_cover_candidate_idx = Some(r_idx);
                }
            } else if r.kind == "video" && first_video_idx.is_none() {
                first_video_idx = Some(r_idx);
            } else if r.kind == "audio" && first_audio_idx.is_none() && r.art_key.as_deref() != Some("") {
                first_audio_idx = Some(r_idx);
            }
        }

        if !detail {
            let index = first_cover_candidate_idx.or(first_photo_idx).or(first_video_idx).or(first_audio_idx);
            summary.cover_url = index.and_then(|idx| listed_cover(media, cover_dir, &items[idx], None));
            entry.summary = summary;
            result.push(entry);
            continue;
        }

        let mut cover_url: Option<String> = None;
        for r in &items {
            let item_id = r.item.to_string();
            entry.item_ids.push(item_id.clone());
            let root = PathBuf::from(&r.mount);
            let path = PathBuf::from(&r.path);
            let source = if r.available {
                verified_file_cached(
                    &mut checker,
                    r.root_id,
                    &root,
                    &r.volume,
                    &r.relative,
                    &path,
                    r.file_key.as_deref(),
                    &r.fingerprint,
                )
                .ok()
            } else {
                None
            };

            if r.kind == "audio" {
                if let Some((full, _)) = source {
                    if cover_url.is_none() {
                        if let Some(cpath) =
                            covers::extract_audio_cover_cached(cover_dir, &full, &r.fingerprint)
                        {
                            if let Ok((u, _)) = media.authorize_cached_cover(&cpath) {
                                cover_url = Some(media::thumb_url(&u, media::thumbs::THUMB_COVER_PX));
                            }
                        }
                    }
                    entry.audio_slices.push(PlaybackSlice {
                        item_id,
                        asset_path: full.to_str().ok_or("无效媒体路径")?.into(),
                        start_ticks: r.start_ticks,
                        end_ticks: r.end_ticks,
                        timebase_den: r.timebase_den,
                        title: r.title.clone(),
                        artist: r.artist.clone().or_else(|| r.album_artist.clone()),
                        album: r.album.clone(),
                        track_no: r.track_no,
                        year: r.year,
                        duration_us: compute_slice_duration_us(
                            r.is_cue_slice,
                            r.start_ticks,
                            r.end_ticks,
                            r.timebase_den,
                            r.duration_us,
                        ),
                        sample_rate: r.sample_rate.and_then(|v| u32::try_from(v).ok()),
                        bit_depth: r.bit_depth.and_then(|v| u16::try_from(v).ok()),
                        replay_gain_track_db: r.rg_track_gain.map(|v| v as f32),
                        replay_gain_track_peak: r.rg_track_peak.map(|v| v as f32),
                        replay_gain_album_db: r.rg_album_gain.map(|v| v as f32),
                        replay_gain_album_peak: r.rg_album_peak.map(|v| v as f32),
                    });
                    summary.online = true;
                }
                continue;
            }

            let grant = source.and_then(|(_, file)| media.authorize_file(&root, &path, &file).ok());
            if let Some((url, _)) = &grant {
                summary.online = true;
                if r.kind == "photo" && (cover_url.is_none() || is_cover_image_stem(&r.path)) {
                    cover_url = Some(media::thumb_url(url, media::thumbs::THUMB_COVER_PX));
                } else if r.kind == "video" && cover_url.is_none() {
                    cover_url = Some(media::thumb_url(url, media::thumbs::THUMB_COVER_PX));
                }
            }
            let (url, thumb_url, preview_url) = visual_urls(&r.kind, &grant);
            entry.visual_items.push(VisualItem {
                item_id,
                title: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                kind: r.kind.clone(),
                online: grant.is_some(),
                picked: r.picked,
                mime: grant.as_ref().map(|(_, mime)| *mime),
                url,
                thumb_url,
                preview_url,
                bytes: r.bytes,
                width: r.width,
                height: r.height,
            });
        }
        summary.cover_url = cover_url;
        entry.summary = summary;
        result.push(entry);
    }

    Ok(result)
}

fn find_sibling_folder_cover(
    db: &Connection,
    media: &media::Library,
    checker: &mut RootChecker,
    root_id: i64,
    audio_rel_path: &str,
    root: &Path,
    volume: &str,
    relative: &str,
) -> Option<String> {
    let target_dir = cue::rel_dir_key(audio_rel_path);
    let target_group = folder_group_key(audio_rel_path);
    let mut stmt = db
        .prepare(
            "SELECT path, file_key, fingerprint, modified FROM asset a
             JOIN asset_catalog c ON c.asset=a.id
             WHERE c.root=?1 AND c.folder=?2 AND kind='photo' AND present=1
             ORDER BY path COLLATE NOCASE",
        )
        .ok()?;
    let mut rows = stmt.query(params![root_id, target_group]).ok()?;
    let mut named_group = None;
    let mut group_first = None;
    let mut group_count = 0usize;
    while let Ok(Some(row)) = rows.next() {
        let path: String = row.get(0).ok()?;
        let cover = ListedCover {
            root: root.to_owned(),
            volume: volume.to_owned(),
            relative: relative.to_owned(),
            path: PathBuf::from(&path),
            file_key: row.get(1).ok()?,
            fingerprint: row.get(2).ok()?,
            modified: row.get(3).ok()?,
            audio: None,
            fallback: None,
        };
        if is_cover_image_stem(&path) {
            if cue::rel_dir_key(&path) == target_dir {
                named_group = Some(cover);
                break;
            }
            named_group.get_or_insert(cover);
        } else {
            group_count += 1;
            group_first.get_or_insert(cover);
        }
    }
    let chosen = named_group.or_else(|| group_first.filter(|_| group_count <= 3))?;
    verified_file_cached(
        checker, root_id, root, volume, relative,
        &chosen.path, chosen.file_key.as_deref(), &chosen.fingerprint,
    ).ok()?;
    media.listed_cover(chosen)
}

fn read_item_cases(
    db: &Connection,
    media: &media::Library,
    cover_dir: &Path,
    item_filter: Option<i64>,
    detail: bool,
) -> Result<Vec<CaseDetail>> {
    let filter = if item_filter.is_some() { "AND x.item=?1" } else { "" };
    let mut query = db.prepare(&format!(
        "{INDEXED_ROWS} {filter} ORDER BY a.path COLLATE NOCASE, coalesce(s.track_no,0), x.item"
    ))?;
    let fetched = query
        .query_map(rusqlite::params_from_iter(item_filter), indexed_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut named_dir_cover = HashMap::<(i64, &str), usize>::new();
    let mut named_group_cover = HashMap::<(i64, &str), usize>::new();
    let mut group_photo_count = HashMap::<(i64, &str), usize>::new();
    let mut group_first_photo = HashMap::<(i64, &str), usize>::new();
    let mut audio_groups = HashSet::<(i64, &str)>::new();
    if item_filter.is_none() {
        for (idx, r) in fetched.iter().enumerate() {
            let dkey = (r.root_id, r.directory.as_str());
            let gkey = (r.root_id, r.folder.as_str());
            if r.kind == "audio" {
                audio_groups.insert(gkey);
                continue;
            }
            if r.kind != "photo" || !r.available {
                continue;
            }
            if is_cover_image_stem(&r.path) {
                named_dir_cover.entry(dkey).or_insert(idx);
                named_group_cover.entry(gkey).or_insert(idx);
            } else {
                *group_photo_count.entry(gkey).or_insert(0) += 1;
                group_first_photo.entry(gkey).or_insert(idx);
            }
        }
    }

    let mut items = Vec::<CaseDetail>::with_capacity(fetched.len());
    let mut checker = RootChecker::new();
    for row in &fetched {
        if item_filter.is_none() && row.kind == "photo" && is_cover_image_stem(&row.path) {
            if audio_groups.contains(&(row.root_id, row.folder.as_str())) {
                continue;
            }
        }
        let item_num = row.item;
        let kind = row.kind.clone();
        let path = Path::new(&row.path);
        let title = row.title.clone().unwrap_or_else(|| path
            .file_stem()
            .or_else(|| path.file_name())
            .map(|s| s.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("ITEM {item_num}")));
        let item_artist = row
            .artist
            .clone()
            .or_else(|| row.album_artist.clone())
            .or_else(|| row.camera_model.clone());
        let item_subtitle = match (&item_artist, &row.album) {
            (Some(art), Some(alb)) => Some(format!("{art} · {alb}")),
            (Some(art), None) => Some(art.clone()),
            (None, Some(alb)) => Some(alb.clone()),
            _ => None,
        };

        let summary = CaseSummary {
            case_id: format!("item:{item_num}"),
            title,
            archive_no: format!("ITM-{item_num:05}"),
            kind: kind.clone(),
            cover_url: None,
            item_count: 1,
            picked_count: usize::from(row.picked),
            year: row.year,
            artist: item_artist,
            subtitle: item_subtitle,
            online: if !detail { row.available } else { false },
            case_style: None,
        };

        let mut entry = CaseDetail {
            summary,
            item_ids: Vec::new(),
            audio_slices: Vec::new(),
            visual_items: Vec::new(),
            resume: None,
        };

        if !detail {
            let sibling = if kind == "audio" && row.art_key.as_deref().is_none_or(str::is_empty) {
                let dkey = (row.root_id, row.directory.as_str());
                let gkey = (row.root_id, row.folder.as_str());
                named_dir_cover.get(&dkey)
                    .or_else(|| named_group_cover.get(&gkey))
                    .or_else(|| group_photo_count.get(&gkey)
                        .filter(|&&count| count <= 3)
                        .and_then(|_| group_first_photo.get(&gkey)))
                    .map(|&i| &fetched[i])
            } else {
                None
            };
            entry.summary.cover_url = listed_cover(media, cover_dir, row, sibling);
            items.push(entry);
            continue;
        }

        let item_id = item_num.to_string();
        entry.item_ids.push(item_id.clone());
        let summary = &mut entry.summary;
        let file_name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let root = PathBuf::from(&row.mount);
        let source = if row.available {
            verified_file_cached(
                &mut checker,
                row.root_id,
                &root,
                &row.volume,
                &row.relative,
                &path,
                row.file_key.as_deref(),
                &row.fingerprint,
            )
            .ok()
        } else {
            None
        };

        if kind == "audio" {
            if let Some((full, _)) = source {
                summary.cover_url = covers::extract_audio_cover_cached(
                    cover_dir, &full, &row.fingerprint,
                )
                .and_then(|cpath| media.authorize_cached_cover(&cpath).ok())
                .map(|(u, _)| media::thumb_url(&u, media::thumbs::THUMB_COVER_PX))
                .or_else(|| find_sibling_folder_cover(
                    db, media, &mut checker, row.root_id, &row.path, &root, &row.volume, &row.relative,
                ));
                if detail {
                    entry.audio_slices.push(PlaybackSlice {
                        item_id,
                        asset_path: full.to_str().ok_or("无效媒体路径")?.into(),
                        start_ticks: row.start_ticks,
                        end_ticks: row.end_ticks,
                        timebase_den: row.timebase_den,
                        title: row.title.clone(),
                        artist: row.artist.clone().or_else(|| row.album_artist.clone()),
                        album: row.album.clone(),
                        track_no: row.track_no,
                        year: row.year,
                        duration_us: compute_slice_duration_us(
                            row.is_cue_slice,
                            row.start_ticks,
                            row.end_ticks,
                            row.timebase_den,
                            row.duration_us,
                        ),
                        sample_rate: row.sample_rate.and_then(|v| u32::try_from(v).ok()),
                        bit_depth: row.bit_depth.and_then(|v| u16::try_from(v).ok()),
                        replay_gain_track_db: row.rg_track_gain.map(|v| v as f32),
                        replay_gain_track_peak: row.rg_track_peak.map(|v| v as f32),
                        replay_gain_album_db: row.rg_album_gain.map(|v| v as f32),
                        replay_gain_album_peak: row.rg_album_peak.map(|v| v as f32),
                    });
                }
                summary.online = true;
            }
            items.push(entry);
            continue;
        }

        let grant = source.and_then(|(_, file)| media.authorize_file(&root, &path, &file).ok());
        if let Some((url, _)) = &grant {
            summary.online = true;
            if kind == "photo" || kind == "video" {
                summary.cover_url = Some(media::thumb_url(url, media::thumbs::THUMB_COVER_PX));
            }
        }
        if detail {
            let (url, thumb_url, preview_url) = visual_urls(&kind, &grant);
            entry.visual_items.push(VisualItem {
                item_id,
                title: file_name,
                kind,
                online: grant.is_some(),
                picked: row.picked,
                mime: grant.as_ref().map(|(_, mime)| *mime),
                url,
                thumb_url,
                preview_url,
                bytes: row.bytes,
                width: row.width,
                height: row.height,
            });
        }
        items.push(entry);
    }
    Ok(items)
}

fn get(
    db: &Connection,
    media: &media::Library,
    cover_dir: &Path,
    case: i64,
    detail: bool,
) -> Result<CaseDetail> {
    read_cases(db, media, cover_dir, Some(case), detail)?
        .pop()
        .ok_or_else(|| "档案盒不存在或已清空".into())
}

pub(super) fn checked_item_path(root: &Path, path: &Path) -> Result<PathBuf> {
    Ok(media::checked_path(root, path)?)
}

/// A list grant is thumbnail-only. It never makes the original available to
/// the webview. No source or cover cache is opened until the thumbnail is used.
#[derive(PartialEq)]
pub(crate) struct ListedCover {
    root: PathBuf,
    volume: String,
    relative: String,
    path: PathBuf,
    file_key: Option<String>,
    fingerprint: String,
    modified: String,
    // (cache directory, art digest from the metadata scan). Old databases
    // may not know whether embedded art exists until the first rescan.
    audio: Option<(PathBuf, Option<String>)>,
    fallback: Option<Box<ListedCover>>,
}

impl ListedCover {
    fn from_row(row: &FolderRow, cache: &Path) -> Self {
        Self {
            root: PathBuf::from(&row.mount),
            volume: row.volume.clone(),
            relative: row.relative.clone(),
            path: PathBuf::from(&row.path),
            file_key: row.file_key.clone(),
            fingerprint: row.fingerprint.clone(),
            modified: row.modified.clone(),
            audio: (row.kind == "audio").then(|| (cache.to_owned(), row.art_key.clone())),
            fallback: None,
        }
    }

    pub(crate) fn cache_key(&self) -> (PathBuf, Option<String>) {
        if let Some((cache, Some(art))) = &self.audio {
            // The art key is only compared, never interpreted as a path.
            return (cache.clone(), Some(art.clone()));
        }
        (self.root.join(&self.path), None)
    }

    pub(crate) fn resolve(&self) -> Option<(PathBuf, fs::File)> {
        let (full, file) = verified_file_cached(
            &mut RootChecker::new(), 0, &self.root, &self.volume, &self.relative,
            &self.path, self.file_key.as_deref(), &self.fingerprint,
        ).ok()?;
        if scan::modified_key(file.metadata().ok()?.modified().ok()?) != self.modified {
            return None;
        }
        let Some((cache, key)) = &self.audio else {
            return Some((full, file));
        };
        let Some(cover) = covers::extract_audio_cover_cached(cache, &full, &self.fingerprint) else {
            return self.fallback.as_ref()?.resolve();
        };
        let name = cover.file_name()?;
        if key.as_ref().is_some_and(|k| name != std::ffi::OsStr::new(k)) {
            return None;
        }
        let path = media::checked_path(cache, Path::new(name)).ok()?;
        let file = fs::File::open(&path).ok()?;
        Some((path, file))
    }
}

fn listed_cover(
    media: &media::Library,
    cache: &Path,
    row: &FolderRow,
    sibling: Option<&FolderRow>,
) -> Option<String> {
    if !row.available {
        return None;
    }
    let selected = if row.kind == "audio" && row.art_key.as_deref() == Some("") {
        sibling?
    } else {
        row
    };
    let mut cover = ListedCover::from_row(selected, cache);
    if selected.kind == "audio" && selected.art_key.is_none() {
        cover.fallback = sibling.map(|r| Box::new(ListedCover::from_row(r, cache)));
    }
    media.listed_cover(cover)
}

#[tauri::command]
pub(super) async fn library_list_cases(
    library: State<'_, Library>,
    media: State<'_, media::Library>,
) -> std::result::Result<Vec<CaseSummary>, String> {
    let media = media.inner().clone();
    let cover_dir = cover_cache_dir(&library.db_path);
    worker(library, move |db| {
        let mut out: Vec<CaseSummary> = read_cases(db, &media, &cover_dir, None, false)?
            .into_iter()
            .map(|c| c.summary)
            .collect();
        let folders = read_folder_cases(db, &media, &cover_dir, None, false)?;
        out.extend(folders.into_iter().map(|c| c.summary));
        Ok(out)
    })
    .await
}

#[tauri::command]
pub(super) async fn library_list_item_cases(
    library: State<'_, Library>,
    media: State<'_, media::Library>,
) -> std::result::Result<Vec<CaseSummary>, String> {
    let media = media.inner().clone();
    let cover_dir = cover_cache_dir(&library.db_path);
    worker(library, move |db| {
        Ok(read_item_cases(db, &media, &cover_dir, None, false)?
            .into_iter()
            .map(|c| c.summary)
            .collect())
    })
    .await
}

#[tauri::command]
pub(super) async fn library_get_case(
    library: State<'_, Library>,
    media: State<'_, media::Library>,
    #[cfg(feature = "p02-audio")] engine: State<'_, crate::audio::P02AudioEngine>,
    case_id: String,
) -> std::result::Result<CaseDetail, String> {
    let media = media.inner().clone();
    let cover_dir = cover_cache_dir(&library.db_path);
    let detail = worker(library, move |db| {
        if let Some(raw) = case_id.strip_prefix("item:") {
            return read_item_cases(db, &media, &cover_dir, Some(id(raw)?), true)?
                .pop()
                .ok_or_else(|| "媒体对象不存在或已被移除".into());
        }
        if let Some(rest) = case_id.strip_prefix("dir:") {
            let (raw_root, dir_rel) = rest.split_once(':').ok_or("无效目录档案编号")?;
            let rid = id(raw_root)?;
            return read_folder_cases(db, &media, &cover_dir, Some((rid, dir_rel)), true)?
                .pop()
                .ok_or_else(|| "目录档案盒不存在或为空".into());
        }
        get(db, &media, &cover_dir, id(&case_id)?, true)
    })
    .await?;

    #[cfg(feature = "p02-audio")]
    for slice in &detail.audio_slices {
        engine.authorize_audio_path(&slice.asset_path);
    }

    Ok(detail)
}

#[tauri::command]
pub(super) async fn library_get_audio_slices(
    library: State<'_, Library>,
    #[cfg(feature = "p02-audio")] engine: State<'_, crate::audio::P02AudioEngine>,
    item_ids: Vec<i64>,
) -> std::result::Result<Vec<PlaybackSlice>, String> {
    let slices = worker(library, move |db| {
        let mut unique_ids = Vec::with_capacity(item_ids.len().min(200));
        let mut seen = HashSet::new();
        for raw_id in item_ids {
            if raw_id > 0 && seen.insert(raw_id) {
                unique_ids.push(raw_id);
                if unique_ids.len() >= 200 {
                    break;
                }
            }
        }
        if unique_ids.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = unique_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT x.item AS item, a.path, a.file_key, a.fingerprint,
                    r.id AS root_id, r.mount, r.volume, r.relative,
                    a.present AND r.online AS available,
                    coalesce(s.start_ticks, 0) AS start_ticks,
                    s.end_ticks AS end_ticks,
                    coalesce(s.timebase_den, 1000000) AS timebase_den,
                    s.item IS NOT NULL AS is_cue_slice,
                    coalesce(s.title, am.title) AS meta_title,
                    coalesce(s.artist, am.artist) AS meta_artist,
                    coalesce(s.album, am.album) AS meta_album,
                    am.album_artist AS meta_album_artist,
                    coalesce(s.track_no, am.track_no) AS meta_track_no,
                    coalesce(s.year, am.year) AS meta_year,
                    am.duration_us AS meta_duration_us,
                    am.sample_rate AS meta_sample_rate,
                    am.bit_depth AS meta_bit_depth,
                    coalesce(s.rg_track_gain, am.rg_track_gain) AS rg_track_gain,
                    coalesce(s.rg_track_peak, am.rg_track_peak) AS rg_track_peak,
                    am.rg_album_gain AS rg_album_gain,
                    am.rg_album_peak AS rg_album_peak
             FROM item_asset x
             JOIN asset a ON a.id=x.asset
             JOIN root r ON r.id=a.root
             LEFT JOIN asset_meta am ON am.asset=a.id
             LEFT JOIN item_slice s ON s.item=x.item
             WHERE x.role='primary' AND a.kind='audio' AND x.item IN ({placeholders})"
        );
        let mut stmt = db.prepare(&sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(unique_ids.iter().copied()))?;
        let mut checker = RootChecker::new();
        let mut by_id: HashMap<i64, PlaybackSlice> = HashMap::new();
        while let Some(row) = rows.next()? {
            let available: bool = row.get("available")?;
            if !available {
                continue;
            }
            let item_num: i64 = row.get("item")?;
            let root = PathBuf::from(row.get::<_, String>("mount")?);
            let rel_path = PathBuf::from(row.get::<_, String>("path")?);
            let root_id: i64 = row.get("root_id")?;
            let vol: String = row.get("volume")?;
            let rel: String = row.get("relative")?;
            let fk: Option<String> = row.get("file_key")?;
            let fp: String = row.get("fingerprint")?;
            let Ok((full, _)) =
                verified_file_cached(&mut checker, root_id, &root, &vol, &rel, &rel_path, fk.as_deref(), &fp)
            else {
                continue;
            };
            let start_ticks = row.get::<_, i64>("start_ticks")?.max(0) as u64;
            let end_ticks = row
                .get::<_, Option<i64>>("end_ticks")?
                .and_then(|v| (v > 0).then_some(v as u64));
            let timebase_den = row.get::<_, i64>("timebase_den")?.max(1) as u32;
            let is_cue_slice: bool = row.get("is_cue_slice")?;
            let meta_title: Option<String> = row.get("meta_title")?;
            let meta_artist: Option<String> = row.get("meta_artist")?;
            let meta_album_artist: Option<String> = row.get("meta_album_artist")?;
            let meta_album: Option<String> = row.get("meta_album")?;
            let meta_track_no: Option<i64> = row.get("meta_track_no")?;
            let meta_year: Option<i64> = row.get("meta_year")?;
            let meta_duration_us: Option<i64> = row.get("meta_duration_us")?;
            let meta_sample_rate: Option<i64> = row.get("meta_sample_rate")?;
            let meta_bit_depth: Option<i64> = row.get("meta_bit_depth")?;
            let rg_track_gain: Option<f64> = row.get("rg_track_gain")?;
            let rg_track_peak: Option<f64> = row.get("rg_track_peak")?;
            let rg_album_gain: Option<f64> = row.get("rg_album_gain")?;
            let rg_album_peak: Option<f64> = row.get("rg_album_peak")?;
            let Some(asset_path) = full.to_str().map(str::to_owned) else {
                continue;
            };
            by_id.insert(
                item_num,
                PlaybackSlice {
                    item_id: item_num.to_string(),
                    asset_path,
                    start_ticks,
                    end_ticks,
                    timebase_den,
                    title: meta_title,
                    artist: meta_artist.or(meta_album_artist),
                    album: meta_album,
                    track_no: meta_track_no,
                    year: meta_year,
                    duration_us: compute_slice_duration_us(
                        is_cue_slice,
                        start_ticks,
                        end_ticks,
                        timebase_den,
                        meta_duration_us,
                    ),
                    sample_rate: meta_sample_rate.and_then(|v| u32::try_from(v).ok()),
                    bit_depth: meta_bit_depth.and_then(|v| u16::try_from(v).ok()),
                    replay_gain_track_db: rg_track_gain.map(|v| v as f32),
                    replay_gain_track_peak: rg_track_peak.map(|v| v as f32),
                    replay_gain_album_db: rg_album_gain.map(|v| v as f32),
                    replay_gain_album_peak: rg_album_peak.map(|v| v as f32),
                },
            );
        }
        Ok(unique_ids
            .into_iter()
            .filter_map(|item_id| by_id.remove(&item_id))
            .collect::<Vec<_>>())
    })
    .await?;

    #[cfg(feature = "p02-audio")]
    for slice in &slices {
        engine.authorize_audio_path(&slice.asset_path);
    }

    Ok(slices)
}

#[tauri::command]
pub(super) async fn library_save_case(
    library: State<'_, Library>,
    media: State<'_, media::Library>,
    draft: CaseDraft,
) -> std::result::Result<CaseSummary, String> {
    let media = media.inner().clone();
    let cover_dir = cover_cache_dir(&library.db_path);
    worker(library, move |db| {
        let case = save(db, draft)?;
        Ok(get(db, &media, &cover_dir, case, false)?.summary)
    })
    .await
}

#[tauri::command]
pub(super) async fn library_delete_case(
    library: State<'_, Library>,
    case_id: String,
) -> std::result::Result<(), String> {
    worker(library, move |db| delete_case(db, id(&case_id)?)).await
}

#[tauri::command]
pub(super) async fn library_save_resume(
    library: State<'_, Library>,
    case_id: String,
    item_id: String,
    position_us: u64,
) -> std::result::Result<(), String> {
    if case_id.starts_with("item:") || case_id.starts_with("dir:") || case_id.starts_with("ctx:") {
        return Ok(());
    }
    worker(library, move |db| {
        save_resume(db, id(&case_id)?, id(&item_id)?, position_us)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::super::tests::Fixture;
    use super::*;

    fn fixture() -> Result<(Fixture, Connection, [i64; 3])> {
        let f = Fixture::new();
        let mut db = open(&f.db)?;
        for name in ["01.jpg", "02.mp4", "03.wav"] {
            fs::write(f.base.join(name), name)?;
        }
        let (v, r) = scan::location(&f.base)?;
        scan::index(&mut db, &f.base, &v, &r)?;
        let rows = page(&db, "", "all", 0)?.rows;
        Ok((f, db, [rows[0].id, rows[1].id, rows[2].id]))
    }

    fn draft(case: Option<i64>, ids: &[i64]) -> CaseDraft {
        CaseDraft {
            case_id: case.map(|n| n.to_string()),
            title: " 实验室 ".into(),
            item_ids: ids.iter().map(ToString::to_string).collect(),
            case_style: Some("lab".into()),
        }
    }

    #[test]
    fn large_catalog_lists_past_five_thousand_and_targets_one_group() -> Result<()> {
        let f = Fixture::new();
        let db = open(&f.db)?;
        let (volume, relative) = scan::location(&f.base)?;
        db.execute("INSERT INTO volume VALUES(?)", [&volume])?;
        db.execute("INSERT INTO root VALUES(1,?,?,?,1)",
            params![volume, relative, f.base.to_str().unwrap()])?;
        // A synthetic pre-upgrade library. There are deliberately no physical
        // files: a list request must neither stat nor decode these originals.
        db.execute_batch(
            "BEGIN;
             WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM numbers WHERE n<5003)
             INSERT INTO asset(id,root,path,kind,bytes,modified,fingerprint)
             SELECT n,1,(CASE WHEN n<=5000 THEN 'Set2/' ELSE 'Set10/' END) || n || '.jpg',
                    'photo',32,'0','fp' || n FROM numbers;
             INSERT INTO item SELECT id FROM asset;
             INSERT INTO item_asset SELECT id,id,'primary' FROM asset;
             COMMIT;"
        )?;
        ensure_catalog(&db)?;
        let media = media::Library::default();
        let cdir = cover_cache_dir(&f.db);
        let items = read_item_cases(&db, &media, &cdir, None, false)?;
        assert_eq!(items.len(), 5003);
        assert!(items.iter().all(|row| row.summary.cover_url.is_some()));
        let tail = page(&db, "", "photo", 5000)?;
        assert_eq!((tail.count, tail.rows.len()), (5003, 3));
        let previous = page(&db, "", "all", 4943)?;
        assert_eq!(previous.rows[57].id, tail.rows[0].id);
        assert_eq!(previous.rows[59].id, tail.rows[2].id);
        assert!(page(&db, "", "all", 5100)?.rows.is_empty());
        let groups = read_folder_cases(&db, &media, &cdir, None, false)?;
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[1].summary.title, "Set10");
        let selected = read_folder_cases(&db, &media, &cdir, Some((1, "Set10")), true)?;
        assert_eq!(selected.len(), 1);
        assert_eq!(selected[0].summary.archive_no, groups[1].summary.archive_no);
        assert_eq!(selected[0].visual_items.len(), 3);
        assert!(selected[0].visual_items.iter().all(|it| !it.online && it.url.is_empty()));
        Ok(())
    }

    #[test]
    fn lazy_thumbnails_revalidate_replacements_and_do_not_grant_originals() -> Result<()> {
        use tauri::http::Request;
        let (f, mut db, _) = fixture()?;
        let media = media::Library::default();
        let cdir = cover_cache_dir(&f.db);
        let before = read_item_cases(&db, &media, &cdir, None, false)?;
        let url = before[0].summary.cover_url.as_ref().unwrap();
        assert_eq!(media::serve(&Request::head(url).body(vec![])?, &media).status(), 200);
        let original = url.replace("/thumb/", "/");
        let request = Request::get(original).body(vec![])?;
        assert_eq!(media::serve(&request, &media).status(), 404);
        let source = f.base.join("01.jpg");
        fs::rename(&source, f.base.join("01.bak"))?;
        fs::write(&source, "new image")?;
        let req = Request::get(url).body(vec![])?;
        assert_eq!(media::serve(&req, &media).status(), 404);
        refresh(&mut db, 1)?;
        let after = read_item_cases(&db, &media, &cdir, None, false)?;
        assert!(after.iter().any(|r| r.summary.online && r.summary.kind == "photo"
            && r.summary.cover_url.is_some() && r.summary.cover_url.as_ref() != Some(url)));
        assert_eq!(media::serve(&req, &media).status(), 404);
        Ok(())
    }

    #[test]
    fn mixed_case_reopens_with_order_cover_picks_and_resume() -> Result<()> {
        let (f, mut db, [photo, video, track]) = fixture()?;
        let media = media::Library::default();
        let cdir = cover_cache_dir(&f.db);
        assert!(read_cases(&db, &media, &cdir, None, false)?.is_empty());
        pick(&mut db, photo, true)?;
        pick(&mut db, track, true)?;
        let case = save(&mut db, draft(None, &[video, track, photo]))?;
        save_resume(&db, case, track, 125_000)?;
        drop(db);
        let mut db = open(&f.db)?;
        let list = read_cases(&db, &media, &cdir, None, false)?;
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].summary.case_id, "1");
        assert_eq!(list[1].summary.picked_count, 2);
        assert_eq!(list[1].summary.item_count, 3);
        assert_eq!(list[1].summary.kind, "mixed");
        assert_eq!(list[1].summary.title, "实验室");
        assert_eq!(list[1].summary.case_style.as_deref(), Some("lab"));
        let picks = get(&db, &media, &cdir, 1, true)?;
        assert_eq!(picks.item_ids, [track, photo].map(|i| i.to_string()));
        let detail = get(&db, &media, &cdir, case, true)?;
        let json = serde_json::to_value(&detail)?;
        assert_eq!(json["resume"]["positionUs"], 125_000);
        assert_eq!(json["resume"]["itemId"], track.to_string());
        assert_eq!(
            detail.item_ids,
            [video, track, photo].map(|i| i.to_string())
        );
        assert_eq!(detail.audio_slices[0].item_id, track.to_string());
        assert_eq!(detail.visual_items[0].item_id, video.to_string());
        let cover = &detail.visual_items[1].url;
        let thumb = detail.visual_items[1].thumb_url.as_ref().expect("photo thumb_url");
        let preview = detail.visual_items[1].preview_url.as_ref().expect("photo preview_url");
        assert!(cover.contains("rhine-media") && !cover.contains("01.jpg"));
        assert!(thumb.contains("/thumb/") && thumb.ends_with("?w=360"));
        assert!(preview.contains("/thumb/") && preview.ends_with("?w=1600"));
        let expected_case_cover = media::thumb_url(cover, media::thumbs::THUMB_COVER_PX);
        assert!(expected_case_cover.ends_with("?w=960"));
        assert_eq!(list[1].summary.cover_url.as_deref(), Some(expected_case_cover.as_str()));
        save(&mut db, draft(Some(case), &[track, photo]))?;
        assert!(get(&db, &media, &cdir, case, true)?.resume.is_some());
        save(&mut db, draft(Some(case), &[photo]))?;
        assert!(get(&db, &media, &cdir, case, true)?.resume.is_none());
        assert!(save_resume(&db, case, track, 100).is_err());
        Ok(())
    }

    #[test]
    fn invalid_edits_preserve_members_and_bookmarks() -> Result<()> {
        let (f, mut db, [photo, video, track]) = fixture()?;
        let media = media::Library::default();
        let cdir = cover_cache_dir(&f.db);
        let case = save(&mut db, draft(None, &[photo, track]))?;
        save_resume(&db, case, track, 42)?;
        assert!(save_resume(&db, case, photo, 1).is_err());
        assert!(save_resume(&db, case, track, 1 << 53).is_err());
        assert!(save(&mut db, draft(Some(1), &[video])).is_err());
        assert!(save(&mut db, draft(Some(case), &[])).is_err());
        assert!(save(&mut db, draft(Some(case), &[track, track])).is_err());
        assert!(save(&mut db, draft(Some(case), &[video, 9999])).is_err());
        let entry = get(&db, &media, &cdir, case, true)?;
        assert_eq!(entry.item_ids, [photo, track].map(|i| i.to_string()));
        assert_eq!(entry.resume.unwrap().position_us, 42);
        Ok(())
    }

    #[test]
    fn stale_paths_never_issue_grants_or_audio_slices() -> Result<()> {
        let (f, mut db, [photo, _, track]) = fixture()?;
        let media = media::Library::default();
        let cdir = cover_cache_dir(&f.db);
        let case = save(&mut db, draft(None, &[photo, track]))?;
        for name in ["01.jpg", "03.wav"] {
            let path = f.base.join(name);
            fs::rename(&path, path.with_extension("bak"))?;
            fs::write(path, "different file")?;
        }
        for _ in 0..2 {
            let detail = get(&db, &media, &cdir, case, true)?;
            assert_eq!(detail.item_ids.len(), 2);
            assert!(detail.audio_slices.is_empty());
            assert!(!detail.visual_items[0].online);
            assert!(detail.visual_items[0].url.is_empty());
            assert!(!detail.summary.online);
            assert!(detail.summary.cover_url.is_none());
            refresh(&mut db, 1)?;
        }
        Ok(())
    }

    #[test]
    fn item_cases_list_and_open_without_manual_case() -> Result<()> {
        let (f, db, [photo, video, track]) = fixture()?;
        let media = media::Library::default();
        let cdir = cover_cache_dir(&f.db);
        assert!(read_cases(&db, &media, &cdir, None, false)?.is_empty());
        let listed = read_item_cases(&db, &media, &cdir, None, false)?;
        assert_eq!(listed.len(), 3);
        assert!(listed[0].summary.cover_url.is_some());
        assert_eq!(listed[0].summary.archive_no, format!("ITM-{photo:05}"));

        let track_detail = read_item_cases(&db, &media, &cdir, Some(track), true)?.pop().unwrap();
        assert_eq!(track_detail.audio_slices.len(), 1);
        assert_eq!(track_detail.summary.title, "03");

        let video_detail = read_item_cases(&db, &media, &cdir, Some(video), true)?.pop().unwrap();
        assert_eq!(video_detail.visual_items.len(), 1);
        assert!(video_detail.visual_items[0].url.contains("rhine-media"));
        Ok(())
    }

    #[test]
    fn delete_custom_case_removes_box_without_touching_assets_or_picked() -> Result<()> {
        let (f, mut db, [photo, _video, track]) = fixture()?;
        let media = media::Library::default();
        let cdir = cover_cache_dir(&f.db);
        pick(&mut db, photo, true)?;
        let case = save(&mut db, draft(None, &[photo, track]))?;
        save_resume(&db, case, track, 55_000)?;

        assert!(delete_case(&mut db, 1).is_err());
        assert!(delete_case(&mut db, 9999).is_err());

        delete_case(&mut db, case)?;
        assert!(get(&db, &media, &cdir, case, true).is_err());

        // System picked collection and underlying media assets remain intact.
        let picked_case = get(&db, &media, &cdir, 1, true)?;
        assert_eq!(picked_case.item_ids, vec![photo.to_string()]);
        let all = page(&db, "", "all", 0)?;
        assert_eq!(all.total, 3);
        Ok(())
    }

    #[test]
    fn manual_audio_case_extracts_embedded_flac_cover_fallback() -> Result<()> {
        let f = Fixture::new();
        let mut db = open(&f.db)?;
        let mut pic_block = Vec::new();
        pic_block.extend_from_slice(&3u32.to_be_bytes());
        pic_block.extend_from_slice(&9u32.to_be_bytes());
        pic_block.extend_from_slice(b"image/png");
        pic_block.extend_from_slice(&0u32.to_be_bytes());
        pic_block.extend_from_slice(&[0u8; 16]);
        let png_bytes = b"\x89PNG\r\n\x1a\npayload_ok";
        pic_block.extend_from_slice(&(png_bytes.len() as u32).to_be_bytes());
        pic_block.extend_from_slice(png_bytes);

        let mut flac_bytes = Vec::new();
        flac_bytes.extend_from_slice(b"fLaC");
        let len = pic_block.len() as u32;
        flac_bytes.push(0x80 | 6);
        flac_bytes.push(((len >> 16) & 0xFF) as u8);
        flac_bytes.push(((len >> 8) & 0xFF) as u8);
        flac_bytes.push((len & 0xFF) as u8);
        flac_bytes.extend_from_slice(&pic_block);
        fs::write(f.base.join("theme_song.flac"), &flac_bytes)?;

        let (v, r) = scan::location(&f.base)?;
        scan::index(&mut db, &f.base, &v, &r)?;
        let rows = page(&db, "", "audio", 0)?.rows;
        let track_id = rows[0].id;
        let case = save(
            &mut db,
            CaseDraft {
                case_id: None,
                title: "Audio OST Case".into(),
                item_ids: vec![track_id.to_string()],
                case_style: Some("rhine".into()),
            },
        )?;

        let media = media::Library::default();
        let cdir = cover_cache_dir(&f.db);
        let list = read_cases(&db, &media, &cdir, None, false)?;
        let created = list
            .iter()
            .find(|c| c.summary.case_id == case.to_string())
            .expect("created audio case");
        assert!(created
            .summary
            .cover_url
            .as_deref()
            .is_some_and(|u| u.ends_with("?w=960")));
        Ok(())
    }

    #[test]
    fn item_cases_resolve_deduped_embedded_and_folder_audio_covers() -> Result<()> {
        let f = Fixture::new();
        let mut db = open(&f.db)?;

        let build_flac_with_art = |payload: &[u8]| -> Vec<u8> {
            let mut pic_block = Vec::new();
            pic_block.extend_from_slice(&3u32.to_be_bytes());
            pic_block.extend_from_slice(&9u32.to_be_bytes());
            pic_block.extend_from_slice(b"image/png");
            pic_block.extend_from_slice(&0u32.to_be_bytes());
            pic_block.extend_from_slice(&[0u8; 16]);
            pic_block.extend_from_slice(&(payload.len() as u32).to_be_bytes());
            pic_block.extend_from_slice(payload);
            let mut out = Vec::from(b"fLaC".as_slice());
            let len = pic_block.len() as u32;
            out.push(0x80 | 6);
            out.push(((len >> 16) & 0xFF) as u8);
            out.push(((len >> 8) & 0xFF) as u8);
            out.push((len & 0xFF) as u8);
            out.extend_from_slice(&pic_block);
            out
        };

        let emb_dir = f.base.join("EmbeddedAlbum");
        fs::create_dir_all(&emb_dir)?;
        let shared_png = b"\x89PNG\r\n\x1a\nshared_album_art_bytes";
        fs::write(emb_dir.join("01_one.flac"), build_flac_with_art(shared_png))?;
        let mut flac2 = build_flac_with_art(shared_png);
        flac2.extend_from_slice(b"extra_audio_frames");
        fs::write(emb_dir.join("02_two.flac"), flac2)?;

        let sib_dir = f.base.join("FolderCoverAlbum");
        fs::create_dir_all(&sib_dir)?;
        fs::write(sib_dir.join("cover.png"), b"\x89PNG\r\n\x1a\nsibling_cover")?;
        fs::write(sib_dir.join("01_untagged.wav"), b"RIFF0000WAVE")?;

        let (v, r) = scan::location(&f.base)?;
        scan::index(&mut db, &f.base, &v, &r)?;

        let media = media::Library::default();
        let cdir = cover_cache_dir(&f.db);
        let listed = read_item_cases(&db, &media, &cdir, None, false)?;
        let audio_items: Vec<_> = listed
            .iter()
            .filter(|c| c.summary.kind == "audio")
            .collect();
        assert_eq!(audio_items.len(), 3);
        let c_emb1 = audio_items
            .iter()
            .find(|c| c.summary.title == "01_one")
            .and_then(|c| c.summary.cover_url.as_deref())
            .expect("first embedded FLAC item cover");
        let c_emb2 = audio_items
            .iter()
            .find(|c| c.summary.title == "02_two")
            .and_then(|c| c.summary.cover_url.as_deref())
            .expect("second embedded FLAC item cover");
        assert!(c_emb1.ends_with("?w=960"));
        assert_eq!(c_emb1, c_emb2, "identical embedded cover art should deduplicate to same coverUrl");
        assert!(!cdir.exists(), "listing may not extract embedded artwork");
        let probe = tauri::http::Request::head(c_emb1).body(vec![])?;
        assert_eq!(media::serve(&probe, &media).status(), 200);
        assert!(cdir.join(covers::art_key(shared_png, "png")).is_file());

        let wav_item = audio_items
            .iter()
            .find(|c| c.summary.title == "01_untagged")
            .expect("sibling cover wav item");
        assert!(wav_item
            .summary
            .cover_url
            .as_deref()
            .is_some_and(|u| u.ends_with("?w=960")));

        // Album cover files inside audio directories supply audio cover fallback
        // and must not clutter standalone ITEMS photo listings.
        assert_eq!(
            listed
                .iter()
                .filter(|c| c.summary.kind == "photo")
                .count(),
            0,
            "folder cover.png inside audio album must be excluded from ITEMS photo cases"
        );

        // Single-item detail fetch must also resolve sibling folder fallback
        let wav_id = id(wav_item.summary.case_id.strip_prefix("item:").unwrap())?;
        let wav_detail = read_item_cases(&db, &media, &cdir, Some(wav_id), true)?
            .pop()
            .unwrap();
        assert_eq!(wav_detail.summary.cover_url, wav_item.summary.cover_url);
        Ok(())
    }

    #[test]
    fn folder_grouping_merges_multi_disc_albums_and_extracts_flac_cover() -> Result<()> {
        assert!(is_disc_dir("Disc 01 山嶂参差 Wrinkled Peaks"));
        assert!(is_disc_dir("CD2"));
        assert!(is_disc_dir("Disk-1"));
        assert!(!is_disc_dir("ENDFIELD"));
        assert!(!is_disc_dir("DISCO"));

        assert_eq!(
            folder_group_key(r"原神\千岩\Disc 01\01.flac"),
            "原神/千岩"
        );
        assert_eq!(
            folder_group_key(r"原神\千岩\Disc 02\02.flac"),
            "原神/千岩"
        );
        assert_eq!(folder_group_key("Disc 01/01.flac"), "");
        assert_eq!(folder_group_key("Endfield/a.png"), "Endfield");

        assert_eq!(natural_cmp("Disc 2", "Disc 10"), Ordering::Less);

        // Build a synthetic FLAC with a valid last METADATA_BLOCK_PICTURE containing a minimal PNG.
        let f = Fixture::new();
        let album_d1 = f.base.join("OST/AlbumOne/Disc 01");
        let album_d2 = f.base.join("OST/AlbumOne/Disc 02");
        let album_cov = f.base.join("OST/AlbumTwo");
        fs::create_dir_all(&album_d1)?;
        fs::create_dir_all(&album_d2)?;
        fs::create_dir_all(&album_cov)?;

        let mut pic_block = Vec::new();
        pic_block.extend_from_slice(&3u32.to_be_bytes());
        pic_block.extend_from_slice(&9u32.to_be_bytes());
        pic_block.extend_from_slice(b"image/png");
        pic_block.extend_from_slice(&0u32.to_be_bytes());
        pic_block.extend_from_slice(&[0u8; 16]);
        let png_bytes = b"\x89PNG\r\n\x1a\npayload_ok";
        pic_block.extend_from_slice(&(png_bytes.len() as u32).to_be_bytes());
        pic_block.extend_from_slice(png_bytes);

        let mut flac_bytes = Vec::new();
        flac_bytes.extend_from_slice(b"fLaC");
        let len = pic_block.len() as u32;
        flac_bytes.push(0x80 | 6);
        flac_bytes.push(((len >> 16) & 0xFF) as u8);
        flac_bytes.push(((len >> 8) & 0xFF) as u8);
        flac_bytes.push((len & 0xFF) as u8);
        flac_bytes.extend_from_slice(&pic_block);

        fs::write(album_d1.join("01.flac"), &flac_bytes)?;
        fs::write(album_d2.join("02.flac"), &flac_bytes)?;
        fs::write(album_cov.join("Cover.jpg"), b"\xFF\xD8\xFFcoverdata")?;
        fs::write(album_cov.join("01.flac"), &flac_bytes)?;

        let mut db = open(&f.db)?;
        let (v, r) = scan::location(&f.base)?;
        scan::index(&mut db, &f.base, &v, &r)?;

        let media = media::Library::default();
        let cdir = cover_cache_dir(&f.db);
        let folders = read_folder_cases(&db, &media, &cdir, None, false)?;
        assert_eq!(folders.len(), 2);
        assert_eq!(folders[0].summary.title, "AlbumOne");
        assert_eq!(folders[0].summary.item_count, 2);
        assert_eq!(folders[0].summary.kind, "audio");
        assert!(folders[0]
            .summary
            .cover_url
            .as_deref()
            .is_some_and(|u| u.contains("?w=960")));

        assert_eq!(folders[1].summary.title, "AlbumTwo");
        assert_eq!(folders[1].summary.kind, "audio");
        assert!(folders[1]
            .summary
            .cover_url
            .as_deref()
            .is_some_and(|u| u.contains("?w=960")));

        let detail = read_folder_cases(&db, &media, &cdir, Some((1, "OST/AlbumOne")), true)?
            .pop()
            .unwrap();
        assert_eq!(detail.audio_slices.len(), 2);
        assert!(detail.audio_slices[0].asset_path.contains("Disc 01"));
        assert!(detail.audio_slices[1].asset_path.contains("Disc 02"));
        Ok(())
    }

    fn build_tagged_flac(title: &str, artist: &str, album: &str, year: &str, track: &str, rg: &str) -> Vec<u8> {
        let mut flac = Vec::from(&b"fLaC"[..]);

        // Block 0: STREAMINFO (34 bytes): 96000Hz, 2ch, 24bit, 960000 samples (10s)
        let mut si = [0u8; 34];
        let sr = 96_000u32;
        let ch_minus1 = 1u32;
        let bps_minus1 = 23u32;
        let samples = 960_000u64;
        si[10] = ((sr >> 12) & 0xFF) as u8;
        si[11] = ((sr >> 4) & 0xFF) as u8;
        si[12] = (((sr & 0x0F) << 4) as u8) | ((ch_minus1 << 1) as u8) | ((bps_minus1 >> 4) as u8);
        si[13] = (((bps_minus1 & 0x0F) << 4) as u8) | (((samples >> 32) & 0x0F) as u8);
        si[14] = ((samples >> 24) & 0xFF) as u8;
        si[15] = ((samples >> 16) & 0xFF) as u8;
        si[16] = ((samples >> 8) & 0xFF) as u8;
        si[17] = (samples & 0xFF) as u8;
        flac.push(0); // non-last type 0
        flac.push(0);
        flac.push(0);
        flac.push(34);
        flac.extend_from_slice(&si);

        // Block 4: VORBIS_COMMENT (last)
        let tags = [
            format!("TITLE={title}"),
            format!("ARTIST={artist}"),
            format!("ALBUM={album}"),
            format!("DATE={year}"),
            format!("TRACKNUMBER={track}"),
            format!("REPLAYGAIN_TRACK_GAIN={rg}"),
            "REPLAYGAIN_TRACK_PEAK=0.9125".to_string(),
        ];
        let mut vc = Vec::new();
        vc.extend_from_slice(&4u32.to_le_bytes());
        vc.extend_from_slice(b"test");
        vc.extend_from_slice(&(tags.len() as u32).to_le_bytes());
        for t in &tags {
            vc.extend_from_slice(&(t.len() as u32).to_le_bytes());
            vc.extend_from_slice(t.as_bytes());
        }
        let vc_len = vc.len() as u32;
        flac.push(0x80 | 4);
        flac.push(((vc_len >> 16) & 0xFF) as u8);
        flac.push(((vc_len >> 8) & 0xFF) as u8);
        flac.push((vc_len & 0xFF) as u8);
        flac.extend_from_slice(&vc);
        flac
    }

    fn build_minimal_jpeg_with_exif(model: &str, date_orig: &str) -> Vec<u8> {
        // Minimal TIFF LE header + IFD0 (Model + ExifIFD ptr) + ExifIFD (DateTimeOriginal)
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II*\0");
        tiff.extend_from_slice(&8u32.to_le_bytes());

        // IFD0 at offset 8: 2 entries -> 2 + 24 + 4 = 30 bytes -> ends at 38
        tiff.extend_from_slice(&2u16.to_le_bytes());
        let model_bytes = [model.as_bytes(), b"\0"].concat();
        let date_bytes = [date_orig.as_bytes(), b"\0"].concat();
        let model_off = 38u32;
        let exif_ifd_off = model_off + model_bytes.len() as u32;
        let date_off = exif_ifd_off + 2 + 12 + 4;

        // Entry 1: Model (0x0110), ASCII (2)
        tiff.extend_from_slice(&0x0110u16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&(model_bytes.len() as u32).to_le_bytes());
        if model_bytes.len() <= 4 {
            let mut pad = [0u8; 4];
            pad[..model_bytes.len()].copy_from_slice(&model_bytes);
            tiff.extend_from_slice(&pad);
        } else {
            tiff.extend_from_slice(&model_off.to_le_bytes());
        }
        // Entry 2: ExifIFD (0x8769), LONG (4)
        tiff.extend_from_slice(&0x8769u16.to_le_bytes());
        tiff.extend_from_slice(&4u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&exif_ifd_off.to_le_bytes());
        // Next IFD
        tiff.extend_from_slice(&0u32.to_le_bytes());

        // Data for Model
        tiff.extend_from_slice(&model_bytes);
        // ExifIFD: 1 entry (DateTimeOriginal 0x9003)
        tiff.extend_from_slice(&1u16.to_le_bytes());
        tiff.extend_from_slice(&0x9003u16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&(date_bytes.len() as u32).to_le_bytes());
        tiff.extend_from_slice(&date_off.to_le_bytes());
        tiff.extend_from_slice(&0u32.to_le_bytes());
        tiff.extend_from_slice(&date_bytes);

        let mut jpg = vec![0xFF, 0xD8];
        // APP1 Exif
        let app1_len = (2 + 6 + tiff.len()) as u16;
        jpg.extend_from_slice(&[0xFF, 0xE1]);
        jpg.extend_from_slice(&app1_len.to_be_bytes());
        jpg.extend_from_slice(b"Exif\0\0");
        jpg.extend_from_slice(&tiff);
        // SOF0 1920x1080
        jpg.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x0B, 0x08]);
        jpg.extend_from_slice(&1080u16.to_be_bytes());
        jpg.extend_from_slice(&1920u16.to_be_bytes());
        jpg.extend_from_slice(&[0x01, 0x01, 0x11, 0x00, 0xFF, 0xD9]);
        jpg
    }

    #[test]
    fn metadata_and_cue_sheet_index_search_and_reconcile_cleanly() -> Result<()> {
        let f = Fixture::new();
        let album_dir = f.base.join("Albums/TestCue");
        fs::create_dir_all(&album_dir)?;

        let flac = build_tagged_flac("FullImage", "Hoyo-Mix", "PerlicaSuite", "2024", "1", "-6.25 dB");
        fs::write(album_dir.join("AlbumDisc.flac"), &flac)?;

        let shot_dir = f.base.join("Shots");
        fs::create_dir_all(&shot_dir)?;
        let jpeg = build_minimal_jpeg_with_exif("LEICA Q3", "2025:03:12 18:30:00");
        fs::write(shot_dir.join("night_frame.jpg"), &jpeg)?;

        // Write a CUE referencing "AlbumDisc.wav" (tests stem fallback -> AlbumDisc.flac)
        let cue_text = "\
REM DATE 2024
PERFORMER \"Yu-Peng Chen\"
TITLE \"Liyue Acoustic\"
FILE \"AlbumDisc.wav\" WAVE
  TRACK 01 AUDIO
    TITLE \"Starfall Prelude\"
    REM REPLAYGAIN_TRACK_GAIN -5.50 dB
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE \"Tributary Resonance\"
    INDEX 01 00:04:01
";
        let cue_path = album_dir.join("AlbumDisc.cue");
        fs::write(&cue_path, cue_text)?;

        let mut db = open(&f.db)?;
        let (v, r) = scan::location(&f.base)?;
        scan::index(&mut db, &f.base, &v, &r)?;

        // Search by metadata: CUE track title, artist, camera model, year
        let by_cue = page(&db, "Tributary", "all", 0)?;
        assert_eq!(by_cue.count, 1);
        assert!(by_cue.rows[0].is_cue_track);
        assert_eq!(by_cue.rows[0].track_no, Some(2));
        assert_eq!(by_cue.rows[0].duration_us, Some(5_986_667));
        assert_eq!(by_cue.rows[0].year, Some(2024));
        let kept_item_id = by_cue.rows[0].id;

        let by_camera = page(&db, "LEICA", "photo", 0)?;
        assert_eq!(by_camera.count, 1);
        assert_eq!(by_camera.rows[0].camera.as_deref(), Some("LEICA Q3"));
        assert_eq!(by_camera.rows[0].year, Some(2025));

        // Folder case exposes 2 contiguous CUE tracks instead of 1 backing file
        let media = media::Library::default();
        let cdir = cover_cache_dir(&f.db);
        let folders = read_folder_cases(&db, &media, &cdir, Some((1, "Albums/TestCue")), true)?;
        assert_eq!(folders.len(), 1);
        let slices = &folders[0].audio_slices;
        assert_eq!(slices.len(), 2);
        assert_eq!(slices[0].title.as_deref(), Some("Starfall Prelude"));
        assert_eq!(slices[0].start_ticks, 0);
        assert_eq!(slices[0].end_ticks, Some(301));
        assert_eq!(slices[0].timebase_den, 75);
        assert_eq!(slices[1].duration_us, Some(5_986_667));
        assert_eq!(slices[0].replay_gain_track_db, Some(-5.5));
        assert_eq!(slices[1].item_id, kept_item_id.to_string());
        assert_eq!(slices[1].start_ticks, 301);
        assert_eq!(slices[1].end_ticks, None);
        assert_eq!(slices[1].sample_rate, Some(96_000));
        assert_eq!(slices[1].bit_depth, Some(24));

        // Pick Track 2, then touch CUE content: item ID and pick must survive!
        pick(&mut db, kept_item_id, true)?;
        fs::write(&cue_path, cue_text.replace("Starfall Prelude", "Starfall Prelude Rev"))?;
        refresh(&mut db, 1)?;
        let picked = page(&db, "", "picked", 0)?;
        assert_eq!(picked.count, 1);
        assert_eq!(picked.rows[0].id, kept_item_id);

        // Removing .cue restores the underlying whole FLAC file cleanly
        fs::remove_file(&cue_path)?;
        refresh(&mut db, 1)?;
        let restored = page(&db, "FullImage", "audio", 0)?;
        assert_eq!(restored.count, 1);
        assert!(!restored.rows[0].is_cue_track);
        Ok(())
    }
}
