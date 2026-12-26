use rusqlite::{params, Connection, TransactionBehavior};
use serde::Serialize;
#[cfg(feature = "stage1")]
use std::collections::HashMap;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
#[cfg(feature = "stage1")]
use tauri::Emitter;
use tauri::{AppHandle, Manager, Runtime, State};

#[cfg(feature = "stage1")]
mod cases;
#[cfg(feature = "stage1")]
pub(crate) use cases::ListedCover;
#[cfg(feature = "stage1")]
mod covers;
#[cfg(feature = "stage1")]
mod cue;
#[cfg(feature = "stage1")]
mod metadata;
mod scan;
#[cfg(test)]
mod tests;
#[cfg(feature = "stage1")]
mod watcher;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct ScanCoordinator {
    active: AtomicBool,
    cancel: AtomicBool,
}

impl ScanCoordinator {
    fn new() -> Self {
        Self {
            active: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
        }
    }
}

struct ScanActiveGuard(Arc<ScanCoordinator>);

impl ScanActiveGuard {
    fn acquire(scan: &Arc<ScanCoordinator>) -> std::result::Result<Self, String> {
        if scan.active.swap(true, Ordering::AcqRel) {
            return Err("媒体库扫描或维护任务正在进行中，请稍后重试".into());
        }
        scan.cancel.store(false, Ordering::Release);
        Ok(Self(Arc::clone(scan)))
    }
}

impl Drop for ScanActiveGuard {
    fn drop(&mut self) {
        self.0.cancel.store(false, Ordering::Release);
        self.0.active.store(false, Ordering::Release);
    }
}

struct Library {
    db_path: PathBuf,
    scan: Arc<ScanCoordinator>,
    #[cfg(feature = "stage1")]
    watcher: Arc<watcher::WatcherCtrl>,
}

fn open(path: &Path) -> Result<Connection> {
    let db = Connection::open(path)?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;")?;
    match db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? {
        0 => {
            let tx = db.unchecked_transaction()?;
            tx.execute_batch(include_str!("migrations/001.sql"))?;
            tx.commit()?;
        }
        1..=5 => {}
        _ => return Err("数据库版本过高".into()),
    }
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? == 1 {
        db.execute_batch("PRAGMA foreign_keys=OFF")?;
        let tx = db.unchecked_transaction()?;
        tx.execute_batch(include_str!("migrations/002.sql"))?;
        if tx.prepare("PRAGMA foreign_key_check")?.exists([])? {
            return Err("foreign key check failed".into());
        }
        tx.commit()?;
        db.execute_batch("PRAGMA foreign_keys=ON")?;
    }
    // A standalone P04 run must keep its own prototype database on v2.
    #[cfg(feature = "stage1")]
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? == 2 {
        let tx = db.unchecked_transaction()?;
        tx.execute_batch(include_str!("migrations/003.sql"))?;
        tx.commit()?;
    }
    #[cfg(feature = "stage1")]
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? == 3 {
        let tx = db.unchecked_transaction()?;
        tx.execute_batch(include_str!("migrations/004.sql"))?;
        tx.commit()?;
    }
    #[cfg(feature = "stage1")]
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? == 4 {
        let tx = db.unchecked_transaction()?;
        tx.execute_batch(include_str!("migrations/005.sql"))?;
        tx.commit()?;
    }
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS asset_dup_idx ON asset(fingerprint, present, root);
         CREATE INDEX IF NOT EXISTS asset_root_status ON asset(root,present);
         CREATE INDEX IF NOT EXISTS asset_missing ON asset(root) WHERE present=0;
         CREATE INDEX IF NOT EXISTS asset_order ON asset(path COLLATE NOCASE);
         CREATE INDEX IF NOT EXISTS asset_kind_order ON asset(kind,path COLLATE NOCASE);
         CREATE INDEX IF NOT EXISTS asset_primary ON item_asset(asset,item) WHERE role='primary';
         CREATE INDEX IF NOT EXISTS member_item ON member(item);
         CREATE INDEX IF NOT EXISTS member_order ON member(case_id,sort_key DESC);
         CREATE INDEX IF NOT EXISTS exclusion_item ON exclusion(item);",
    )?;
    #[cfg(feature = "stage1")]
    cases::ensure_catalog(&db)?;
    Ok(db)
}

fn open_fast(path: &Path) -> Result<Connection> {
    let db = Connection::open(path)?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch("PRAGMA foreign_keys=ON;")?;
    Ok(db)
}

#[derive(Serialize)]
struct Root {
    id: i64,
    mount: String,
    online: bool,
    volume: String,
    count: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    id: i64,
    path: String,
    kind: String,
    bytes: u64,
    hash: String,
    online: bool,
    duplicate: bool,
    picked: bool,
    root: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    album: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    year: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    camera: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_us: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sample_rate: Option<i64>,
    is_cue_track: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    track_no: Option<i64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    roots: Vec<Root>,
    rows: Vec<Row>,
    total: usize,
    count: usize,
    dead_count: usize,
}

fn page(db: &Connection, query: &str, scope: &str, offset: usize) -> Result<Page> {
    // Count and reverse-offset queries must observe the same snapshot even
    // if a background watcher commits a scan between the two statements.
    let _snapshot = db.is_autocommit().then(|| db.unchecked_transaction()).transpose()?;
    let roots=db.prepare("SELECT r.id,r.mount,r.online,r.volume,(SELECT count(*) FROM asset a WHERE a.root=r.id) FROM root r ORDER BY r.id")?
 .query_map([],|r|Ok(Root{id:r.get(0)?,mount:r.get(1)?,online:r.get(2)?,volume:r.get(3)?,count:r.get(4)?}))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let total = roots.iter().map(|r| r.count).sum();
    let dead_count: usize = db.query_row("SELECT count(*) FROM asset WHERE present=0", [], |r| r.get(0))?;
    let needle = query.trim();

    #[cfg(feature = "stage1")]
    let (filter, term) = if needle.is_empty() {
        ("(?1 IS NOT NULL)", String::new())
    } else if needle.chars().count() >= 3 {
        (
            "x.item IN (SELECT rowid FROM item_search WHERE item_search MATCH ?1)",
            format!("\"{}\"", needle.replace('"', "\"\"")),
        )
    } else {
        (
            "(instr(lower(a.path),lower(?1))>0 OR instr(lower(coalesce(s.title,am.title,'')),lower(?1))>0 OR instr(lower(coalesce(s.artist,am.artist,am.album_artist,'')),lower(?1))>0 OR instr(lower(coalesce(s.album,am.album,'')),lower(?1))>0 OR instr(lower(coalesce(am.camera_model,'')),lower(?1))>0 OR instr(coalesce(cast(coalesce(s.year,am.year) AS TEXT),''),?1)>0)",
            needle.to_string(),
        )
    };
    #[cfg(not(feature = "stage1"))]
    let (filter, term) = if needle.chars().count() >= 3 {
        (
            "a.id IN (SELECT rowid FROM search WHERE search MATCH ?1)",
            format!("\"{}\"", needle.replace('"', "\"\"")),
        )
    } else {
        ("instr(lower(a.path),lower(?1))>0", needle.to_string())
    };

    let dup = "(a.present=1 AND r.online=1 AND EXISTS(SELECT 1 FROM asset b INDEXED BY asset_dup_idx
               WHERE b.fingerprint=a.fingerprint AND b.present=1 AND b.id<>a.id
                 AND b.root IN (SELECT id FROM root WHERE online=1)))";
    let condition = match scope {
        "all" => "1",
        "duplicates" => dup,
        "offline" => "(NOT r.online OR NOT a.present)",
        "picked" => "m.item IS NOT NULL",
        "photo" | "audio" | "video" => "a.kind=?2",
        _ => return Err("未知分类".into()),
    };
    let order = if scope == "picked" {
        "m.sort_key DESC"
    } else if scope == "duplicates" {
        "a.fingerprint,a.id,x.item"
    } else {
        #[cfg(feature = "stage1")]
        {
            "a.path COLLATE NOCASE, coalesce(s.track_no, 0), x.item"
        }
        #[cfg(not(feature = "stage1"))]
        {
            "a.path COLLATE NOCASE,a.id"
        }
    };

    #[cfg(feature = "stage1")]
    let from = format!(
        "FROM asset a JOIN root r ON r.id=a.root JOIN item_asset x ON x.asset=a.id AND x.role='primary'
         LEFT JOIN asset_meta am ON am.asset=a.id
         LEFT JOIN item_slice s ON s.item=x.item
         LEFT JOIN member m ON m.item=x.item AND m.case_id=1
         WHERE {filter} AND ({condition}) AND ?2 IS NOT NULL"
    );
    #[cfg(not(feature = "stage1"))]
    let from=format!("FROM asset a JOIN root r ON r.id=a.root JOIN item_asset x ON x.asset=a.id AND x.role='primary'
 LEFT JOIN member m ON m.item=x.item AND m.case_id=1 WHERE {filter} AND ({condition}) AND ?2 IS NOT NULL");

    // Most requests do not need metadata, CUE or membership for the count.
    // Keep short queries on the full expression (they search metadata as well).
    let count: usize = if needle.is_empty() && scope == "duplicates" {
        db.query_row(
            "SELECT count(*) FROM asset a INDEXED BY asset_dup_idx
             CROSS JOIN item_asset x INDEXED BY asset_primary ON x.asset=a.id AND x.role='primary'
             WHERE a.present=1 AND a.root IN (SELECT id FROM root WHERE online=1)
             AND a.fingerprint IN (
                 SELECT fingerprint FROM asset INDEXED BY asset_dup_idx
                 WHERE present=1 AND root IN (SELECT id FROM root WHERE online=1)
                 GROUP BY fingerprint HAVING count(*)>1
             )",
            [], |r| r.get(0),
        )?
    } else if cfg!(feature = "stage1") && (needle.is_empty() || needle.chars().count() >= 3) {
        let extra = match scope {
            "all" => "",
            "picked" => "JOIN member m ON m.case_id=1 AND m.item=x.item",
            "offline" | "duplicates" => "JOIN asset a ON a.id=x.asset JOIN root r ON r.id=a.root",
            _ => "JOIN asset a ON a.id=x.asset",
        };
        db.query_row(
            &format!("SELECT count(*) FROM item_asset x {extra}
                      WHERE x.role='primary' AND {filter} AND ({condition}) AND ?2 IS NOT NULL"),
            params![term, scope],
            |r| r.get(0),
        )?
    } else {
        db.query_row(&format!("SELECT count(*) {from}"), params![term, scope], |r| r.get(0))?
    };

    #[cfg(feature = "stage1")]
    let select_cols = format!(
        "x.item,a.path,a.kind,a.bytes,a.fingerprint,(r.online AND a.present),{dup},m.item IS NOT NULL,a.root,
         coalesce(s.title, am.title),
         coalesce(s.artist, am.artist, am.album_artist),
         coalesce(s.album, am.album),
         coalesce(s.year, am.year),
         am.camera_model,
         am.duration_us,
         am.sample_rate,
         s.item IS NOT NULL,
         coalesce(s.track_no, am.track_no), coalesce(s.start_ticks,0), s.end_ticks, coalesce(s.timebase_den,1)"
    );
    #[cfg(not(feature = "stage1"))]
    let select_cols = format!(
        "x.item,a.path,a.kind,a.bytes,a.fingerprint,(r.online AND a.present),{dup},m.item IS NOT NULL,a.root"
    );

    let remaining = count.saturating_sub(offset);
    let limit = remaining.min(60);
    let from_end = remaining - limit;
    let (sql, skip) = if cfg!(feature = "stage1") && needle.is_empty()
        && matches!(scope, "all" | "photo" | "audio" | "video" | "duplicates")
    {
        // Seek from the nearer end of the indexed sequence. Postpone wide
        // metadata and duplicate lookups until the requested IDs are known.
        let reverse = from_end < offset;
        let index = match scope {
            "all" => "asset_order",
            "duplicates" => "asset_dup_idx",
            _ => "asset_kind_order",
        };
        let direction = if reverse {
            if scope == "duplicates" {
                "a.fingerprint DESC,a.id DESC,x.item DESC"
            } else {
                "a.path COLLATE NOCASE DESC,coalesce(s.track_no,0) DESC,x.item DESC"
            }
        } else {
            order
        };
        let sql = format!(
            "WITH picked_page AS MATERIALIZED (
                SELECT a.id AS asset,x.item FROM asset a INDEXED BY {index}
                CROSS JOIN item_asset x INDEXED BY asset_primary ON x.asset=a.id AND x.role='primary'
                JOIN root r ON r.id=a.root LEFT JOIN item_slice s ON s.item=x.item
                WHERE {filter} AND ({condition}) AND ?2 IS NOT NULL
                ORDER BY {direction} LIMIT {limit} OFFSET ?3
             )
             SELECT {select_cols} FROM picked_page x
             JOIN asset a ON a.id=x.asset JOIN root r ON r.id=a.root
             LEFT JOIN asset_meta am ON am.asset=a.id LEFT JOIN item_slice s ON s.item=x.item
             LEFT JOIN member m ON m.item=x.item AND m.case_id=1
             ORDER BY {order}"
        );
        (sql, if reverse { from_end } else { offset })
    } else {
        (format!("SELECT {select_cols} {from} ORDER BY {order} LIMIT 60 OFFSET ?3"), offset)
    };
    let rows = db
        .prepare(&sql)?
        .query_map(params![term, scope, skip], |r| {
            #[cfg(feature = "stage1")]
            {
                Ok(Row {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    kind: r.get(2)?,
                    bytes: r.get(3)?,
                    hash: r.get(4)?,
                    online: r.get(5)?,
                    duplicate: r.get(6)?,
                    picked: r.get(7)?,
                    root: r.get(8)?,
                    title: r.get(9)?,
                    artist: r.get(10)?,
                    album: r.get(11)?,
                    year: r.get(12)?,
                    camera: r.get(13)?,
                    duration_us: cases::compute_slice_duration_us(
                        r.get(16)?, r.get(18)?, r.get(19)?, r.get(20)?, r.get(14)?,
                    ).map(|n| i64::try_from(n).unwrap_or(i64::MAX)),
                    sample_rate: r.get(15)?,
                    is_cue_track: r.get(16)?,
                    track_no: r.get(17)?,
                })
            }
            #[cfg(not(feature = "stage1"))]
            {
                Ok(Row {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    kind: r.get(2)?,
                    bytes: r.get(3)?,
                    hash: r.get(4)?,
                    online: r.get(5)?,
                    duplicate: r.get(6)?,
                    picked: r.get(7)?,
                    root: r.get(8)?,
                    title: None,
                    artist: None,
                    album: None,
                    year: None,
                    camera: None,
                    duration_us: None,
                    sample_rate: None,
                    is_cue_track: false,
                    track_no: None,
                })
            }
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Page {
        roots,
        rows,
        total,
        count,
        dead_count,
    })
}

fn pick(db: &mut Connection, id: i64, picked: bool) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if picked {
        tx.execute("DELETE FROM exclusion WHERE case_id=1 AND item=?", [id])?;
        tx.execute("INSERT OR IGNORE INTO member SELECT 1,?,coalesce(max(sort_key),0)+1 FROM member WHERE case_id=1",[id])?;
    } else {
        tx.execute("DELETE FROM member WHERE case_id=1 AND item=?", [id])?;
        tx.execute("INSERT OR IGNORE INTO exclusion VALUES(1,?)", [id])?;
    }
    tx.commit()?;
    Ok(())
}

fn known(db: &Connection, id: i64) -> Result<(String, String, String)> {
    Ok(db.query_row(
        "SELECT mount,volume,relative FROM root WHERE id=?",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?)
}
#[cfg(any(feature = "stage1", test))]
fn refresh(db: &mut Connection, id: i64) -> Result<scan::Stats> {
    refresh_with_control(db, id, &scan::ScanControl::default())
}

fn refresh_with_control(
    db: &mut Connection,
    id: i64,
    control: &scan::ScanControl<'_>,
) -> Result<scan::Stats> {
    let (mount, volume, relative) = known(db, id)?;
    let Some(base) = scan::resolve(&mount, &volume, &relative) else {
        db.execute("UPDATE root SET online=0 WHERE id=?", [id])?;
        return Err("目录离线或卷已更换。请通过添加目录重新选择原目录，索引已保留。".into());
    };
    scan::scan_volume_with_control(db, &base, &volume, &relative, control)
}

#[cfg(feature = "stage1")]
fn remove_root_db(db: &mut Connection, root_id: i64) -> Result<usize> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let exists: bool = tx
        .prepare("SELECT 1 FROM root WHERE id=?")?
        .exists([root_id])?;
    if !exists {
        return Err("媒体根目录不存在".into());
    }
    let items: Vec<i64> = {
        let mut stmt = tx.prepare(
            "SELECT DISTINCT x.item FROM item_asset x
             JOIN asset a ON a.id=x.asset
             WHERE a.root=?",
        )?;
        let out = stmt
            .query_map([root_id], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        out
    };
    let removed_assets: usize = tx.query_row(
        "SELECT count(*) FROM asset WHERE root=?",
        [root_id],
        |r| r.get(0),
    )?;
    scan::delete_items_cascade(&tx, &items)?;
    tx.execute("DELETE FROM cue_sheet WHERE root=?", [root_id])?;
    tx.execute("DELETE FROM asset WHERE root=?", [root_id])?;
    tx.execute("DELETE FROM root WHERE id=?", [root_id])?;
    tx.commit()?;
    Ok(removed_assets)
}

#[cfg(feature = "stage1")]
fn prune_offline_db(db: &mut Connection, root_id: Option<i64>) -> Result<usize> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let dead_assets: Vec<i64> = {
        let mut stmt = tx.prepare(
            "SELECT id FROM asset WHERE present=0 AND (?1 IS NULL OR root=?1)",
        )?;
        let out = stmt
            .query_map([root_id], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        out
    };
    if dead_assets.is_empty() {
        return Ok(0);
    }
    let items: Vec<i64> = {
        let mut stmt = tx.prepare(
            "SELECT DISTINCT x.item FROM item_asset x
             JOIN asset a ON a.id=x.asset
             WHERE a.present=0 AND (?1 IS NULL OR a.root=?1)",
        )?;
        let out = stmt
            .query_map([root_id], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        out
    };
    scan::delete_items_cascade(&tx, &items)?;
    let deleted = tx.execute(
        "DELETE FROM asset WHERE present=0 AND (?1 IS NULL OR root=?1)",
        [root_id],
    )?;
    tx.commit()?;
    Ok(deleted)
}

#[cfg(feature = "stage1")]
struct VerifiedItem {
    asset_id: i64,
    is_cue: bool,
    full: PathBuf,
    fingerprint: String,
    kind: String,
}

#[cfg(feature = "stage1")]
fn resolve_verified_item_path(db: &Connection, item_id: i64) -> Result<VerifiedItem> {
    let is_cue: bool = db
        .prepare("SELECT 1 FROM item_slice WHERE item=?")?
        .exists([item_id])?;
    let row = db.query_row(
        "SELECT a.id, r.mount, r.volume, r.relative, a.path, a.file_key, a.fingerprint,
                (a.present AND r.online) AS available, a.kind
         FROM item_asset x
         JOIN asset a ON a.id=x.asset
         JOIN root r ON r.id=a.root
         WHERE x.item=?1 AND x.role='primary'
         LIMIT 1",
        [item_id],
        |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, bool>(7)?,
                r.get::<_, String>(8)?,
            ))
        },
    )?;
    let (asset_id, mount, volume, relative, rel_path, file_key, fingerprint, available, kind) = row;
    if !available {
        return Err("文件当前离线或所在卷已断开".into());
    }
    let root = Path::new(&mount);
    if scan::location(root)
        .map(|(v, r)| v == volume && r == relative)
        .unwrap_or(false)
        == false
    {
        return Err("媒体根目录卷标已变更，请先重新扫描".into());
    }
    let full = cases::checked_item_path(root, Path::new(&rel_path))?;
    let mut file = fs::File::open(&full)?;
    if !scan::matches_index(&mut file, file_key.as_deref(), &fingerprint)? {
        return Err("磁盘文件已被修改或替换，请重新扫描后再试".into());
    }
    Ok(VerifiedItem { asset_id, is_cue, full, fingerprint, kind })
}

#[cfg(feature = "stage1")]
fn open_copy(path: &Path, keep: bool) -> Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_DELETE};
        // Keep the survivor readable but pinned against replacement/deletion.
        options.share_mode(if keep { FILE_SHARE_READ } else { FILE_SHARE_READ | FILE_SHARE_DELETE });
    }
    #[cfg(not(windows))]
    let _ = keep;
    Ok(options.open(path)?)
}

#[cfg(feature = "stage1")]
fn identical_copy(original: &mut fs::File, copy: &mut fs::File) -> Result<bool> {
    use std::io::{Read, Seek};
    let mut left = original.metadata()?.len();
    if left != copy.metadata()?.len() || !scan::distinct_files(original, copy)? {
        return Ok(false);
    }
    original.rewind()?;
    copy.rewind()?;
    let mut a = vec![0u8; 256 * 1024];
    let mut b = vec![0u8; a.len()];
    while left != 0 {
        let n = left.min(a.len() as u64) as usize;
        original.read_exact(&mut a[..n])?;
        copy.read_exact(&mut b[..n])?;
        if a[..n] != b[..n] {
            return Ok(false);
        }
        left -= n as u64;
    }
    Ok(true)
}

#[cfg(feature = "stage1")]
fn trash_duplicate_with<F>(db: &mut Connection, item_id: i64, mut trash_fn: F) -> Result<()>
where
    F: FnMut(&Path) -> Result<()>,
{
    // Serialize the last-copy decision and the move, including across connections.
    // The fast index hashes only three windows of large files. Re-read all bytes
    // before a destructive action; two overlapping library roots are not copies.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let VerifiedItem { asset_id, is_cue, full, fingerprint, .. } =
        resolve_verified_item_path(&tx, item_id)?;
    if is_cue {
        return Err("CUE 分轨共享整轨母带文件，不能直接移入回收站".into());
    }
    let mut original = open_copy(&full, false)?;
    if !scan::matches_index(&mut original, None, &fingerprint)? {
        return Err("目标文件内容已变化，请重新扫描".into());
    }
    let _survivor = {
        let mut stmt = tx.prepare(
            "SELECT min(x.item) FROM asset a JOIN root r ON r.id=a.root
             JOIN item_asset x ON x.asset=a.id AND x.role='primary'
             WHERE a.fingerprint=?1 AND a.id<>?2 AND a.present=1 AND r.online=1
             GROUP BY a.id",
        )?;
        let mut rows = stmt.query(params![fingerprint, asset_id])?;
        let mut pinned = None;
        while let Some(row) = rows.next()? {
            let Ok(peer) = resolve_verified_item_path(&tx, row.get(0)?) else { continue };
            let Ok(mut file) = open_copy(&peer.full, true) else { continue };
            if identical_copy(&mut original, &mut file)? {
                pinned = Some(file);
                break;
            }
        }
        pinned.ok_or("安全拦截：没有其他可验证的完整副本，已拒绝删除")?
    };
    let items: Vec<i64> = {
        let mut stmt = tx.prepare("SELECT item FROM item_asset WHERE asset=?")?;
        let out = stmt
            .query_map([asset_id], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        out
    };
    scan::delete_items_cascade(&tx, &items)?;
    tx.execute("DELETE FROM asset WHERE id=?", [asset_id])?;
    if scan::distinct_files(&original, &fs::File::open(&full)?)? {
        return Err("目标文件已被替换，请重新扫描".into());
    }
    trash_fn(&full)?;
    tx.commit()?;
    Ok(())
}

#[cfg(all(windows, feature = "stage1"))]
fn send_to_recycle_bin(path: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_SILENT, FO_DELETE,
        SHFILEOPSTRUCTW,
    };

    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    wide.push(0);
    wide.push(0);
    let mut op = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: PCWSTR(wide.as_ptr()),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT).0 as u16,
        ..Default::default()
    };
    let rc = unsafe { SHFileOperationW(&mut op) };
    if rc != 0 || op.fAnyOperationsAborted.as_bool() {
        return Err(format!("移入回收站失败 (code={rc})").into());
    }
    Ok(())
}

async fn worker<T: Send + 'static>(
    library: State<'_, Library>,
    f: impl FnOnce(&mut Connection) -> Result<T> + Send + 'static,
) -> std::result::Result<T, String> {
    let path = library.db_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        open_fast(&path)
            .and_then(|mut db| f(&mut db))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn library_scan<R: Runtime>(
    #[cfg_attr(not(feature = "stage1"), allow(unused_variables))]
    app: AppHandle<R>,
    library: State<'_, Library>,
    id: Option<i64>,
) -> std::result::Result<Option<scan::Stats>, String> {
    let _active_guard = ScanActiveGuard::acquire(&library.scan)?;

    let folder_base = if id.is_none() {
        let Some(folder) = rfd::AsyncFileDialog::new().pick_folder().await else {
            return Ok(None);
        };
        Some(folder.path().to_owned())
    } else {
        None
    };

    let db_path = library.db_path.clone();
    let scan_coord = Arc::clone(&library.scan);
    #[cfg(feature = "stage1")]
    let app_clone = app.clone();

    let res = tauri::async_runtime::spawn_blocking(move || -> std::result::Result<Option<scan::Stats>, String> {
        let mut db = open_fast(&db_path).map_err(|e| e.to_string())?;
        #[cfg(feature = "stage1")]
        let progress_cb = |ev: scan::ScanProgressEvent| {
            let _ = app_clone.emit("library://scan-progress", &ev);
        };
        #[cfg(not(feature = "stage1"))]
        let progress_cb = |_ev: scan::ScanProgressEvent| {};

        let control = scan::ScanControl {
            root_id: id,
            cancel: Some(&scan_coord.cancel),
            on_progress: Some(&progress_cb),
        };
        let outcome = if let Some(root_id) = id {
            refresh_with_control(&mut db, root_id, &control)
        } else if let Some(base) = folder_base {
            let base = scan_directory(base).ok_or("请选择可读取的本地目录")?;
            let (vol, rel) = scan::location(&base).map_err(|e| e.to_string())?;
            scan::scan_volume_with_control(&mut db, &base, &vol, &rel, &control)
        } else {
            return Ok(None);
        };

        match outcome {
            Ok(stats) => Ok(Some(stats)),
            Err(e) if e.to_string() == "SCAN_CANCELLED" => {
                #[cfg(feature = "stage1")]
                let _ = app_clone.emit(
                    "library://scan-progress",
                    scan::ScanProgressEvent {
                        active: false,
                        root_id: id,
                        phase: "cancelled".into(),
                        scanned: 0,
                        added: 0,
                        reused: 0,
                        current_path: String::new(),
                    },
                );
                Ok(None)
            }
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())??;

    #[cfg(feature = "stage1")]
    if res.is_some() {
        library.watcher.request_reload();
    }

    Ok(res)
}

fn is_valid_local_dir(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if !meta.is_dir() || meta.is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    true
}

fn scan_directory(path: PathBuf) -> Option<PathBuf> {
    if !is_valid_local_dir(&path) {
        return None;
    }
    let canonical = fs::canonicalize(path).ok()?;
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        // GetVolumePathNameW returns a normal drive mount. Do not reinterpret
        // device paths or UNC shares as local folders.
        match canonical.components().next()? {
            Component::Prefix(prefix) => match prefix.kind() {
                Prefix::VerbatimDisk(_) => {
                    let local = PathBuf::from(canonical.to_str()?.strip_prefix(r"\\?\")?);
                    return (fs::canonicalize(&local).ok()? == canonical).then_some(local);
                }
                Prefix::Disk(_) => {}
                _ => return None,
            },
            _ => return None,
        }
    }
    Some(canonical)
}

#[cfg(feature = "stage1")]
#[tauri::command]
async fn library_scan_paths<R: Runtime>(
    app: AppHandle<R>,
    library: State<'_, Library>,
    paths: Vec<String>,
) -> std::result::Result<scan::Stats, String> {
    let mut dirs = Vec::<PathBuf>::new();
    let mut seen = std::collections::HashSet::<PathBuf>::new();
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(canon) = scan_directory(PathBuf::from(trimmed)) {
            if seen.insert(canon.clone()) {
                dirs.push(canon);
            }
        }
    }
    if dirs.is_empty() {
        return Err("请拖入本地文件夹以导入媒体目录".into());
    }
    let _active_guard = ScanActiveGuard::acquire(&library.scan)?;

    let db_path = library.db_path.clone();
    let scan_coord = Arc::clone(&library.scan);
    let app_clone = app.clone();

    let stats = tauri::async_runtime::spawn_blocking(move || -> std::result::Result<scan::Stats, String> {
        let mut db = open_fast(&db_path).map_err(|e| e.to_string())?;
        let progress_cb = |ev: scan::ScanProgressEvent| {
            let _ = app_clone.emit("library://scan-progress", &ev);
        };
        let control = scan::ScanControl {
            root_id: None,
            cancel: Some(&scan_coord.cancel),
            on_progress: Some(&progress_cb),
        };
        let mut total = scan::Stats::default();
        for dir in dirs {
            let (vol, rel) = scan::location(&dir).map_err(|e| e.to_string())?;
            let s = scan::scan_volume_with_control(&mut db, &dir, &vol, &rel, &control)
                .map_err(|e| e.to_string())?;
            total.added += s.added;
            total.changed += s.changed;
            total.moved += s.moved;
            total.missing += s.missing;
            total.reused += s.reused;
            total.skipped += s.skipped;
        }
        Ok(total)
    })
    .await
    .map_err(|e| e.to_string())??;

    library.watcher.request_reload();
    Ok(stats)
}

#[cfg(feature = "stage1")]
fn list_recipes_db(db: &Connection) -> Result<HashMap<String, String>> {
    let mut stmt = db.prepare("SELECT item, recipe_json FROM item_recipe")?;
    let mut rows = stmt.query([])?;
    let mut out = HashMap::new();
    while let Some(r) = rows.next()? {
        let item: i64 = r.get(0)?;
        let json: String = r.get(1)?;
        out.insert(item.to_string(), json);
    }
    Ok(out)
}

#[cfg(feature = "stage1")]
fn save_recipe_db(db: &mut Connection, item_id: i64, recipe_json: Option<&str>) -> Result<()> {
    if item_id < 1 {
        return Err("无效的媒体编号".into());
    }
    let trimmed = recipe_json.map(str::trim).filter(|s| !s.is_empty());
    match trimmed {
        None => {
            db.execute("DELETE FROM item_recipe WHERE item=?1", [item_id])?;
        }
        Some(json) => {
            if json.len() > 65_536 {
                return Err("调色配方数据过大".into());
            }
            let exists: bool = db
                .prepare("SELECT 1 FROM item WHERE id=?1")?
                .exists([item_id])?;
            if !exists {
                return Err("目标媒体记录不存在".into());
            }
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            db.execute(
                "INSERT INTO item_recipe(item, recipe_json, updated_at) VALUES(?1, ?2, ?3)
                 ON CONFLICT(item) DO UPDATE SET recipe_json=excluded.recipe_json, updated_at=excluded.updated_at",
                params![item_id, json, now],
            )?;
        }
    }
    Ok(())
}

#[cfg(feature = "stage1")]
#[tauri::command]
async fn library_list_recipes(library: State<'_, Library>) -> std::result::Result<HashMap<String, String>, String> {
    worker(library, |db| list_recipes_db(db)).await
}

#[cfg(feature = "stage1")]
#[tauri::command]
async fn library_save_recipe(
    library: State<'_, Library>,
    item_id: i64,
    recipe_json: Option<String>,
) -> std::result::Result<(), String> {
    worker(library, move |db| save_recipe_db(db, item_id, recipe_json.as_deref())).await
}

#[cfg(feature = "stage1")]
#[tauri::command]
fn library_cancel_scan(library: State<'_, Library>) {
    library.scan.cancel.store(true, Ordering::Release);
}

#[cfg(feature = "stage1")]
#[tauri::command]
async fn library_remove_root(
    library: State<'_, Library>,
    root_id: i64,
) -> std::result::Result<usize, String> {
    let _guard = ScanActiveGuard::acquire(&library.scan)?;
    let watcher = Arc::clone(&library.watcher);
    let removed = worker(library, move |db| remove_root_db(db, root_id)).await?;
    watcher.request_reload();
    Ok(removed)
}

#[cfg(feature = "stage1")]
#[tauri::command]
async fn library_prune_offline(
    library: State<'_, Library>,
    root_id: Option<i64>,
) -> std::result::Result<usize, String> {
    let _guard = ScanActiveGuard::acquire(&library.scan)?;
    worker(library, move |db| prune_offline_db(db, root_id)).await
}

#[cfg(feature = "stage1")]
#[tauri::command]
async fn library_reveal_item(
    library: State<'_, Library>,
    item_id: i64,
) -> std::result::Result<(), String> {
    let VerifiedItem { full, .. } =
        worker(library, move |db| resolve_verified_item_path(db, item_id)).await?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", full.display()))
            .spawn()
            .map_err(|e| format!("打开资源管理器失败: {e}"))?;
    }
    #[cfg(not(windows))]
    {
        let _ = full;
    }
    Ok(())
}

#[cfg(feature = "stage1")]
#[tauri::command]
async fn library_trash_duplicate(
    library: State<'_, Library>,
    item_id: i64,
) -> std::result::Result<(), String> {
    let _guard = ScanActiveGuard::acquire(&library.scan)?;
    let watcher = Arc::clone(&library.watcher);
    worker(library, move |db| {
        #[cfg(windows)]
        {
            trash_duplicate_with(db, item_id, send_to_recycle_bin)
        }
        #[cfg(not(windows))]
        {
            let _ = (db, item_id);
            Err("当前平台暂不支持移入回收站".into())
        }
    })
    .await?;
    watcher.request_reload();
    Ok(())
}

#[cfg(feature = "stage1")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VideoSubtitleTrack {
    id: String,
    label: String,
    file_name: String,
    format: String,
    raw_text: String,
}

#[cfg(feature = "stage1")]
fn discover_video_subtitles_for_path(video_path: &Path) -> Vec<VideoSubtitleTrack> {
    const MAX_SUBTITLE_BYTES: u64 = 4 * 1024 * 1024;
    let Some(parent) = video_path.parent() else {
        return Vec::new();
    };
    let Some(video_stem) = video_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
    else {
        return Vec::new();
    };
    let stem_low = video_stem.to_ascii_lowercase();
    let Ok(entries) = fs::read_dir(parent) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() || meta.is_symlink() || meta.len() > MAX_SUBTITLE_BYTES {
            continue;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                continue;
            }
        }
        let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
            continue;
        };
        let ext_low = ext.to_ascii_lowercase();
        let format = match ext_low.as_str() {
            "srt" => "srt",
            "ass" | "ssa" => "ass",
            "vtt" => "vtt",
            _ => continue,
        };
        let Some(sub_stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let sub_low = sub_stem.to_ascii_lowercase();
        let matches = sub_low == stem_low
            || sub_low
                .strip_prefix(&stem_low)
                .is_some_and(|rest| rest.starts_with('.') || rest.starts_with('_') || rest.starts_with('-'));
        if !matches {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let raw_text = crate::text_decode::decode_text_bytes(&bytes);
        if raw_text.trim().is_empty() {
            continue;
        }
        let suffix = sub_stem[video_stem.len()..]
            .trim_start_matches(['.', '_', '-', ' '])
            .trim();
        let file_name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let label = if suffix.is_empty() {
            format!("DEFAULT · {}", format.to_ascii_uppercase())
        } else {
            format!("{} · {}", suffix.to_ascii_uppercase(), format.to_ascii_uppercase())
        };
        found.push(VideoSubtitleTrack {
            id: format!("sub:{file_name}"),
            label,
            file_name,
            format: format.to_owned(),
            raw_text,
        });
    }
    found.sort_by(|a, b| a.file_name.to_ascii_lowercase().cmp(&b.file_name.to_ascii_lowercase()));
    found.truncate(16);
    found
}

#[cfg(feature = "stage1")]
fn video_subtitles(db: &Connection, item_id: i64) -> Result<Vec<VideoSubtitleTrack>> {
    let item = resolve_verified_item_path(db, item_id)?;
    if item.kind != "video" {
        return Ok(Vec::new());
    }
    Ok(discover_video_subtitles_for_path(&item.full))
}

#[cfg(feature = "stage1")]
#[tauri::command]
async fn library_list_video_subtitles(
    library: State<'_, Library>,
    item_id: i64,
) -> std::result::Result<Vec<VideoSubtitleTrack>, String> {
    worker(library, move |db| video_subtitles(db, item_id)).await
}

#[cfg(feature = "stage1")]
#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub thumb_bytes: u64,
    pub thumb_files: u64,
    pub cover_bytes: u64,
    pub cover_files: u64,
    pub total_bytes: u64,
    pub total_files: u64,
}

#[cfg(feature = "stage1")]
#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CacheClearReport {
    pub removed_files: u64,
    pub freed_bytes: u64,
    pub stats: CacheStats,
}

#[cfg(feature = "stage1")]
pub(crate) fn cache_dirs_for_db(db_path: &Path) -> (PathBuf, PathBuf) {
    let parent = db_path.parent().unwrap_or_else(|| Path::new("."));
    (parent.join("thumbs"), parent.join("covers"))
}

#[cfg(feature = "stage1")]
fn dir_file_stats(dir: &Path) -> (u64, u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    let mut bytes = 0u64;
    let mut files = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_file() {
            bytes = bytes.saturating_add(meta.len());
            files = files.saturating_add(1);
        }
    }
    (bytes, files)
}

#[cfg(feature = "stage1")]
fn clear_dir_files(dir: &Path) -> (u64, u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    let mut removed = 0u64;
    let mut freed = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_file() {
            let len = meta.len();
            if fs::remove_file(&path).is_ok() {
                removed = removed.saturating_add(1);
                freed = freed.saturating_add(len);
            }
        }
    }
    (removed, freed)
}

#[cfg(feature = "stage1")]
pub(crate) fn measure_cache_stats(db_path: &Path) -> CacheStats {
    let (thumb_dir, cover_dir) = cache_dirs_for_db(db_path);
    let (thumb_bytes, thumb_files) = dir_file_stats(&thumb_dir);
    let (cover_bytes, cover_files) = dir_file_stats(&cover_dir);
    CacheStats {
        thumb_bytes,
        thumb_files,
        cover_bytes,
        cover_files,
        total_bytes: thumb_bytes.saturating_add(cover_bytes),
        total_files: thumb_files.saturating_add(cover_files),
    }
}

#[cfg(feature = "stage1")]
pub(crate) fn clear_cache_dirs(db_path: &Path) -> CacheClearReport {
    let (thumb_dir, cover_dir) = cache_dirs_for_db(db_path);
    let (t_rem, t_freed) = clear_dir_files(&thumb_dir);
    let (c_rem, c_freed) = clear_dir_files(&cover_dir);
    CacheClearReport {
        removed_files: t_rem.saturating_add(c_rem),
        freed_bytes: t_freed.saturating_add(c_freed),
        stats: measure_cache_stats(db_path),
    }
}

#[cfg(feature = "stage1")]
#[tauri::command]
async fn library_cache_stats(library: State<'_, Library>) -> std::result::Result<CacheStats, String> {
    let db_path = library.db_path.clone();
    tauri::async_runtime::spawn_blocking(move || measure_cache_stats(&db_path))
        .await
        .map_err(|e| format!("读取磁盘缓存统计失败: {e}"))
}

#[cfg(feature = "stage1")]
#[tauri::command]
async fn library_clear_cache(
    library: State<'_, Library>,
    media: State<'_, crate::media::Library>,
) -> std::result::Result<CacheClearReport, String> {
    let db_path = library.db_path.clone();
    let (_, cover_dir) = cache_dirs_for_db(&db_path);
    let report = tauri::async_runtime::spawn_blocking(move || clear_cache_dirs(&db_path))
        .await
        .map_err(|e| format!("清理磁盘缓存失败: {e}"))?;
    covers::clear_negative_cover_cache();
    media.purge_cached_prefix(&cover_dir);
    Ok(report)
}

#[cfg(feature = "stage1")]
#[tauri::command]
fn library_get_watch_enabled(library: State<'_, Library>) -> bool {
    library.watcher.is_enabled()
}

#[cfg(feature = "stage1")]
#[tauri::command]
fn library_set_watch_enabled(library: State<'_, Library>, enabled: bool) -> bool {
    library.watcher.set_enabled(enabled)
}
#[tauri::command]
async fn library_page(
    library: State<'_, Library>,
    query: String,
    scope: String,
    offset: usize,
) -> std::result::Result<Page, String> {
    worker(library, move |db| page(db, &query, &scope, offset)).await
}
#[tauri::command]
async fn library_pick(
    library: State<'_, Library>,
    id: i64,
    picked: bool,
) -> std::result::Result<(), String> {
    worker(library, move |db| pick(db, id, picked)).await
}

pub fn handler() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool {
    #[cfg(feature = "stage1")]
    {
        tauri::generate_handler![
            library_scan,
            library_scan_paths,
            library_cancel_scan,
            library_remove_root,
            library_prune_offline,
            library_reveal_item,
            library_trash_duplicate,
            library_get_watch_enabled,
            library_set_watch_enabled,
            library_list_video_subtitles,
            library_cache_stats,
            library_clear_cache,
            library_list_recipes,
            library_save_recipe,
            library_page,
            library_pick,
            cases::library_list_cases,
            cases::library_list_item_cases,
            cases::library_get_case,
            cases::library_get_audio_slices,
            cases::library_save_case,
            cases::library_delete_case,
            cases::library_save_resume
        ]
    }
    #[cfg(not(feature = "stage1"))]
    {
        tauri::generate_handler![library_scan, library_page, library_pick]
    }
}

pub fn setup<R: Runtime>(app: &mut tauri::App<R>) -> Result<()> {
    let dir = app
        .path()
        .app_local_data_dir()?
        .join(if cfg!(feature = "stage1") {
            "library"
        } else {
            "P04"
        });
    fs::create_dir_all(&dir)?;
    let path = dir.join("library.sqlite3");
    let db = open(&path)?;
    let roots = db
        .prepare("SELECT id FROM root")?
        .query_map([], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for root in roots {
        let (mount, volume, rel) = known(&db, root)?;
        let resolved = scan::resolve(&mount, &volume, &rel);
        let online = resolved.is_some();
        let current = resolved.as_deref().and_then(Path::to_str).unwrap_or(&mount);
        db.execute(
            "UPDATE root SET online=?,mount=? WHERE id=?",
            params![online, current, root],
        )?;
    }
    let scan = Arc::new(ScanCoordinator::new());
    #[cfg(feature = "stage1")]
    let watcher = {
        let ctrl = Arc::new(watcher::WatcherCtrl::new(true));
        watcher::spawn_watcher(
            app.handle().clone(),
            path.clone(),
            Arc::clone(&scan),
            Arc::clone(&ctrl),
        );
        ctrl
    };
    app.manage(Library {
        db_path: path,
        scan,
        #[cfg(feature = "stage1")]
        watcher,
    });
    Ok(())
}
