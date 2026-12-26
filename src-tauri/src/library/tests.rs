use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) struct Fixture {
    dir: PathBuf,
    pub(super) base: PathBuf,
    pub(super) db: PathBuf,
}
impl Fixture {
    pub(super) fn new() -> Self {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join(".local/P04")
            .join(format!(
                "test-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
        let base = dir.join("京都");
        fs::create_dir_all(&base).unwrap();
        Self {
            base,
            db: dir.join("test.sqlite"),
            dir,
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let parent = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join(".local/P04")
            .canonicalize()
            .unwrap();
        if self.dir.canonicalize().unwrap().parent() == Some(parent.as_path())
            && self
                .dir
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("test-")
        {
            fs::remove_dir_all(&self.dir).unwrap();
        }
    }
}
#[test]
fn cjk_search_copies_and_manual_membership() -> Result<()> {
    let f = Fixture::new();
    let mut db = open(&f.db)?;
    for name in ["京都夜景.JPG", "周杰伦.flac", "夜.mp4", "ignored.txt"] {
        fs::write(f.base.join(name), "a")?;
    }
    let (vol, rel) = scan::location(&f.base)?;
    assert_eq!(scan::index(&mut db, &f.base, &vol, &rel)?.added, 3);
    for (q, num) in [
        ("夜", 2),
        ("京都", 1),
        ("周杰伦", 1),
        ("JpG", 1),
        ("\" OR *", 0),
    ] {
        assert_eq!(page(&db, q, "all", 0)?.count, num);
    }
    assert_eq!(page(&db, "", "duplicates", 0)?.count, 3);
    let id = page(&db, "", "photo", 0)?.rows[0].id;
    pick(&mut db, id, true)?;
    fs::rename(f.base.join("京都夜景.JPG"), f.base.join("新夜景.JPG"))?;
    let s = refresh(&mut db, 1)?;
    assert_eq!((s.reused, s.moved), (2, 1));
    assert_eq!(page(&db, "新夜景", "picked", 0)?.rows[0].id, id);
    assert_eq!(page(&db, "京都", "all", 0)?.count, 0);
    pick(&mut db, id, false)?;
    refresh(&mut db, 1)?;
    assert_eq!(page(&db, "", "picked", 0)?.count, 0);
    assert_eq!(
        db.query_row("SELECT count(*) FROM exclusion", [], |r| r
            .get::<_, usize>(0))?,
        1
    );
    Ok(())
}

#[test]
#[cfg(windows)]
fn find_fixture_by_real_windows_volume_guid_after_stale_mount() -> Result<()> {
    let f = Fixture::new();
    let (volume, relative) = scan::location(&f.base)?;
    assert_eq!(
        scan::resolve("missing-mount", &volume, &relative),
        Some(f.base.clone())
    );
    Ok(())
}

#[test]
fn remount_keeps_identity_but_another_volume_gets_an_independent_copy() -> Result<()> {
    let f = Fixture::new();
    fs::write(f.base.join("样片.mp4"), b"movie")?;
    let mut db = open(&f.db)?;
    scan::index(&mut db, &f.base, "disk-a", "album")?;
    pick(&mut db, 1, true)?;
    let dest = f.dir.join("other");
    fs::rename(&f.base, &dest)?;
    assert!(refresh(&mut db, 1).is_err());
    assert_eq!(page(&db, "", "offline", 0)?.count, 1);
    drop(db);
    let mut db = open(&f.db)?;
    let s = scan::index(&mut db, &dest, "disk-a", "album")?;
    assert_eq!((s.reused, s.added), (1, 0));
    assert!(page(&db, "", "picked", 0)?.rows[0].online);
    scan::index(&mut db, &dest, "disk-b", "album")?;
    assert_eq!(page(&db, "", "offline", 0)?.count, 1);
    assert_eq!(page(&db, "", "duplicates", 0)?.count, 0);
    assert_eq!(page(&db, "", "picked", 0)?.count, 1);
    assert!(scan::index(&mut db, &f.base, "disk-a", "album").is_err());
    assert_eq!(known(&db, 1)?.0, dest.to_str().unwrap());
    Ok(())
}

#[test]
#[ignore = "writes 10,000 tiny isolated fixture files under .local"]
fn ten_thousand() -> Result<()> {
    let f = Fixture::new();
    let mut db = open(&f.db)?;
    let (vol, rel) = scan::location(&f.base)?;
    for i in 0u32..10_000 {
        fs::write(f.base.join(format!("夜景京都-{i:05}.jpg")), i.to_le_bytes())?;
    }
    let cold = scan::index(&mut db, &f.base, &vol, &rel)?;
    let warm = refresh(&mut db, 1)?;
    fs::write(f.base.join("夜景京都-00001.jpg"), b"changed")?;
    fs::rename(
        f.base.join("夜景京都-00002.jpg"),
        f.base.join("renamed.jpg"),
    )?;
    fs::remove_file(f.base.join("夜景京都-00003.jpg"))?;
    fs::write(f.base.join("new.jpg"), b"new")?;
    let delta = refresh(&mut db, 1)?;
    println!("cold {cold:?}, warm {warm:?}, delta {delta:?}");
    assert_eq!((cold.added, warm.reused), (10000, 10000));
    assert_eq!(
        (
            delta.added,
            delta.reused,
            delta.moved,
            delta.missing,
            delta.changed
        ),
        (1, 9997, 1, 1, 1)
    );
    assert_eq!(page(&db, "夜景京都", "all", 9960)?.rows.len(), 39);
    Ok(())
}

#[test]
fn swaps_and_reused_names_keep_picks_with_original_files() -> Result<()> {
    let f = Fixture::new();
    let mut db = open(&f.db)?;
    let a = f.base.join("a.jpg");
    let b = f.base.join("b.jpg");
    let tmp = f.base.join("temp");
    fs::write(&a, b"aaa")?;
    fs::write(&b, b"bbb")?;
    let (v, r) = scan::location(&f.base)?;
    scan::index(&mut db, &f.base, &v, &r)?;
    let id = page(&db, "a.jpg", "all", 0)?.rows[0].id;
    pick(&mut db, id, true)?;
    fs::rename(&a, &tmp)?;
    fs::rename(&b, &a)?;
    fs::rename(&tmp, &b)?;
    assert_eq!(refresh(&mut db, 1)?.moved, 2);
    assert_eq!(page(&db, "b.jpg", "picked", 0)?.rows[0].id, id);
    fs::rename(&a, &tmp)?;
    refresh(&mut db, 1)?;
    fs::rename(&b, &a)?;
    refresh(&mut db, 1)?;
    assert_eq!(page(&db, "a.jpg", "picked", 0)?.rows[0].id, id);
    fs::rename(&a, &tmp.with_extension("old"))?;
    fs::write(&a, b"ccc")?;
    refresh(&mut db, 1)?;
    assert!(!page(&db, "", "picked", 0)?.rows[0].online);
    assert_eq!(
        page(&db, "", "all", 0)?
            .rows
            .iter()
            .filter(|r| r.online && !r.picked)
            .count(),
        1
    );
    Ok(())
}

#[test]
fn edits_during_rename_and_concurrent_picks_survive_rescans() -> Result<()> {
    let f = Fixture::new();
    let mut db = open(&f.db)?;
    let a = f.base.join("a.jpg");
    let b = f.base.join("b.jpg");
    fs::write(&a, b"old")?;
    let (v, r) = scan::location(&f.base)?;
    scan::index(&mut db, &f.base, &v, &r)?;
    fs::rename(&a, &b)?;
    fs::write(&b, b"edited")?;
    let mut other = open(&f.db)?;
    other.busy_timeout(std::time::Duration::ZERO)?;
    let result = scan::index_with(&mut db, &f.base, &v, &r, || pick(&mut other, 1, true))?;
    assert_eq!(result.moved, 1);
    for _ in 0..2 {
        assert_eq!(refresh(&mut db, 1)?.reused, 1);
        let p = page(&db, "b.jpg", "picked", 0)?;
        assert_eq!((p.total, p.rows[0].id), (1, 1));
    }
    Ok(())
}

#[test]
fn upgrade_preserves_v1_members_and_search_then_cleans_deleted_assets() -> Result<()> {
    let f = Fixture::new();
    let old = Connection::open(&f.db)?;
    old.execute_batch(include_str!("migrations/001.sql"))?;
    old.execute_batch(
        "INSERT INTO volume VALUES('v');
    INSERT INTO root VALUES(1,'v','a','a',1);
    INSERT INTO asset VALUES(7,1,'old.jpg','photo',7,'1','fingerprint','key',1);
    INSERT INTO item VALUES(9);
    INSERT INTO item_asset VALUES(9,7,'primary');
    INSERT INTO member VALUES(1,9,12);",
    )?;
    drop(old);
    let db = open(&f.db)?;
    assert_eq!(page(&db, "old", "picked", 0)?.rows[0].id, 9);
    assert!(db.execute("DELETE FROM asset", []).is_err());
    db.execute_batch("DELETE FROM item_asset;DELETE FROM asset;")?;
    assert_eq!(
        db.query_row("SELECT count(*) FROM search", [], |r| r.get::<_, usize>(0))?,
        0
    );
    Ok(())
}

#[test]
fn unsupported_audio_extensions_are_skipped_while_supported_formats_index() -> Result<()> {
    let f = Fixture::new();
    let mut db = open(&f.db)?;
    for name in [
        "ok.flac",
        "ok.mp3",
        "ok.wav",
        "ok.m4a",
        "ok.aac",
        "ok.ogg",
        "skip.opus",
        "skip.ape",
        "skip.wv",
        "skip.aiff",
    ] {
        fs::write(f.base.join(name), name)?;
    }
    let (v, r) = scan::location(&f.base)?;
    let stats = scan::index(&mut db, &f.base, &v, &r)?;
    assert_eq!(stats.added, 6);
    assert_eq!(page(&db, "", "audio", 0)?.count, 6);
    Ok(())
}

#[cfg(feature = "stage1")]
#[test]
fn root_unbind_prune_offline_and_safe_duplicate_guards() -> Result<()> {
    let f = Fixture::new();
    let root_a = f.base.join("RootA");
    let root_b = f.base.join("RootB");
    fs::create_dir_all(&root_a)?;
    fs::create_dir_all(&root_b)?;

    let dup_bytes = b"identical-master-photo-payload";
    fs::write(root_a.join("keep_a.jpg"), dup_bytes)?;
    fs::write(root_a.join("stale_dead.jpg"), b"stale-payload")?;
    fs::write(root_b.join("dup_b.jpg"), dup_bytes)?;
    fs::write(root_b.join("unique_b.jpg"), b"unique-b-payload")?;

    let mut db = open(&f.db)?;
    let (va, ra) = scan::location(&root_a)?;
    let (vb, rb) = scan::location(&root_b)?;
    scan::index(&mut db, &root_a, &va, &ra)?;
    scan::index(&mut db, &root_b, &vb, &rb)?;

    // Delete stale_dead on disk & rescan RootA -> becomes present=0 (dead)
    fs::remove_file(root_a.join("stale_dead.jpg"))?;
    scan::index(&mut db, &root_a, &va, &ra)?;
    let p_dead = page(&db, "", "all", 0)?;
    assert_eq!(p_dead.dead_count, 1);

    // Mark RootB unplugged offline (`online=0`, `present=1`) and verify prune keeps unplugged items!
    let root_b_id: i64 = db.query_row(
        "SELECT id FROM root WHERE mount=?",
        [root_b.to_str().unwrap()],
        |r| r.get(0),
    )?;
    db.execute("UPDATE root SET online=0 WHERE id=?", [root_b_id])?;
    assert_eq!(prune_offline_db(&mut db, None)?, 1);
    let after_prune = page(&db, "", "all", 0)?;
    assert_eq!(after_prune.dead_count, 0);
    // keep_a (online) + dup_b (unplugged present=1) + unique_b (unplugged present=1) remain!
    assert_eq!(after_prune.total, 3);

    // Re-online RootB: now keep_a and dup_b are live duplicates; unique_b is sole copy.
    db.execute("UPDATE root SET online=1 WHERE id=?", [root_b_id])?;
    let unique_b_id = page(&db, "unique_b", "all", 0)?.rows[0].id;
    assert!(trash_duplicate_with(&mut db, unique_b_id, |_| Ok(())).is_err());

    let dup_b_id = page(&db, "dup_b", "duplicates", 0)?
        .rows
        .into_iter()
        .find(|r| r.path == "dup_b.jpg")
        .unwrap()
        .id;
    let mut trashed = Vec::new();
    trash_duplicate_with(&mut db, dup_b_id, |p| {
        trashed.push(p.to_path_buf());
        fs::remove_file(p)?;
        Ok(())
    })?;
    assert_eq!(trashed.len(), 1);
    // Remaining keep_a must still exist and no longer be marked duplicate or trashable!
    let keep_a_id = page(&db, "keep_a", "all", 0)?.rows[0].id;
    assert!(trash_duplicate_with(&mut db, keep_a_id, |_| Ok(())).is_err());

    // Unbind RootB from DB: must keep unique_b.jpg on disk!
    remove_root_db(&mut db, root_b_id)?;
    assert!(root_b.join("unique_b.jpg").is_file());
    assert_eq!(page(&db, "", "all", 0)?.roots.len(), 1);
    Ok(())
}

#[cfg(feature = "stage1")]
#[test]
fn cue_only_edits_emit_changes_and_invalid_replacements_restore_whole_files() -> Result<()> {
    let f = Fixture::new();
    let cue = f.base.join("audio.cue");
    fs::write(f.base.join("audio.wav"), b"audio")?;
    let valid = "FILE \"audio.wav\" WAVE\nTRACK 01 AUDIO\n TITLE \"Hello\"\n INDEX 01 00:00:00\n";
    fs::write(&cue, valid)?;
    let mut db = open(&f.db)?;
    let (vol, rel) = scan::location(&f.base)?;
    scan::index(&mut db, &f.base, &vol, &rel)?;
    let item = page(&db, "Hello", "audio", 0)?.rows[0].id;
    let modified = cue.metadata()?.modified()?;
    fs::write(&cue, valid.replace("Hello", "World"))?;
    fs::OpenOptions::new().write(true).open(&cue)?.set_modified(modified)?;
    assert_eq!(refresh(&mut db, 1)?.changed, 1);
    assert_eq!(page(&db, "World", "audio", 0)?.rows[0].id, item);
    assert_eq!(refresh(&mut db, 1)?.changed, 0);
    fs::write(&cue, "TRACK 01 AUDIO\n INDEX 01 00:00:00\n")?;
    assert_eq!(refresh(&mut db, 1)?.changed, 1);
    let restored = page(&db, "", "audio", 0)?;
    assert_eq!(restored.count, 1);
    assert!(!restored.rows[0].is_cue_track);
    Ok(())
}

#[cfg(feature = "stage1")]
#[test]
fn malformed_cue_tracks_do_not_reuse_the_previous_file_or_track() {
    let sheet = cue::parse_cue_bytes(br#"FILE "good.wav" WAVE
TRACK 01 AUDIO
  TITLE "First"
  INDEX 01 00:01:00
TRACK 02 MODE1/2352
  TITLE "Data"
  INDEX 01 00:05:00
FILE "..\outside.wav" WAVE
TRACK 03 AUDIO
  INDEX 01 00:10:00
FILE "good.wav" WAVE
TRACK 01 AUDIO
  INDEX 01 00:11:00
TRACK 04 AUDIO
  INDEX 01 00:00:00
TRACK 05 AUDIO
  INDEX 01 00:12:00
"#);
    assert_eq!(sheet.tracks.len(), 2);
    assert_eq!(sheet.tracks[0].title, "First");
    assert_eq!(sheet.tracks[0].start_ticks, 75);
    assert_eq!(sheet.tracks[0].end_ticks, Some(12 * 75));
    assert_eq!(sheet.tracks[1].track_no, 5);
}

#[cfg(feature = "stage1")]
#[test]
fn recycle_rechecks_full_copy_identity_and_serializes_other_writers() -> Result<()> {
    let f = Fixture::new();
    let sub = f.base.join("sub");
    fs::create_dir(&sub)?;
    let first = sub.join("one.jpg");
    let other = f.base.join("two.jpg");
    let mut bytes = vec![0u8; 512 * 1024];
    fs::write(&first, &bytes)?;
    // Deliberately differ only outside the index sampling windows.
    bytes[96 * 1024] = 1;
    fs::write(&other, &bytes)?;
    let mut db = open(&f.db)?;
    for dir in [&f.base, &sub] {
        let (vol, rel) = scan::location(dir)?;
        scan::index(&mut db, dir, &vol, &rel)?;
    }
    let id = page(&db, "one", "all", 0)?.rows[0].id;
    assert!(trash_duplicate_with(&mut db, id, |_| panic!("alias or partial match")).is_err());
    fs::remove_file(&other)?;
    assert!(trash_duplicate_with(&mut db, id, |_| panic!("missing survivor")).is_err());
    fs::copy(&first, &other)?;
    refresh(&mut db, 1)?;
    let mut concurrent = open_fast(&f.db)?;
    concurrent.busy_timeout(std::time::Duration::ZERO)?;
    let mut checked = false;
    let failure = trash_duplicate_with(&mut db, id, |_| {
        assert!(concurrent.transaction_with_behavior(TransactionBehavior::Immediate).is_err());
        checked = true;
        Err("simulated shell cancellation".into())
    });
    assert!(checked && failure.is_err());
    assert!(resolve_verified_item_path(&db, id).is_ok());
    assert!(first.exists() && other.exists());
    Ok(())
}

#[cfg(feature = "stage1")]
#[test]
fn discovers_gbk_srt_and_utf8_ass_sidecar_subtitles_for_video() -> Result<()> {
    let f = Fixture::new();
    let video = f.base.join("Endfield_OP.mp4");
    fs::write(&video, b"fake-mp4")?;
    // GBK-encoded sidecar .srt matching exact video stem
    let mut gbk_srt = b"1\r\n00:00:01,000 --> 00:00:04,000\r\n".to_vec();
    gbk_srt.extend_from_slice(&[0xD6, 0xD5, 0xC4, 0xA9, 0xB5, 0xD8, b'\r', b'\n']); // "终末地" in GBK
    fs::write(f.base.join("Endfield_OP.srt"), gbk_srt)?;
    fs::write(
        f.base.join("Endfield_OP.zh.ass"),
        "[Script Info]\nTitle: Demo\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:02.00,0:00:05.00,Default,,0,0,0,,{\\b1}Rhine Archive{\\b0}\n",
    )?;
    // Unrelated subtitle in same folder must NOT match
    fs::write(
        f.base.join("Other_Video.srt"),
        "1\n00:00:00,000 --> 00:00:01,000\nIgnore me\n",
    )?;

    let root = scan_directory(f.base.canonicalize()?).expect("local drag/drop root");
    assert_eq!(root, f.base);
    assert!(scan_directory(video.clone()).is_none());
    let mut db = open(&f.db)?;
    let (vol, rel) = scan::location(&root)?;
    scan::index(&mut db, &root, &vol, &rel)?;
    let id = page(&db, "", "video", 0)?.rows[0].id;
    let found = video_subtitles(&db, id)?;
    db.execute("UPDATE root SET online=0", [])?;
    assert!(video_subtitles(&db, id).is_err());
    assert_eq!(found.len(), 2);
    assert_eq!(found[0].file_name, "Endfield_OP.srt");
    assert_eq!(found[0].format, "srt");
    assert_eq!(found[0].label, "DEFAULT · SRT");
    assert!(found[0].raw_text.contains("终末地"));
    assert_eq!(found[1].file_name, "Endfield_OP.zh.ass");
    assert_eq!(found[1].format, "ass");
    assert_eq!(found[1].label, "ZH · ASS");
    assert!(found[1].raw_text.contains("Rhine Archive"));
    Ok(())
}

#[cfg(feature = "stage1")]
#[test]
fn cache_stats_and_clear_only_remove_thumb_and_cover_files() -> Result<()> {
    let f = Fixture::new();
    let (thumb_dir, cover_dir) = cache_dirs_for_db(&f.db);
    fs::create_dir_all(&thumb_dir)?;
    fs::create_dir_all(&cover_dir)?;
    fs::write(&f.db, b"sqlite-placeholder")?;
    fs::write(thumb_dir.join("a.jpg"), vec![1u8; 128])?;
    fs::write(thumb_dir.join("b.jpg"), vec![2u8; 256])?;
    fs::write(cover_dir.join("c.png"), vec![3u8; 512])?;

    let db_bytes_before = fs::read(&f.db)?;
    let before = measure_cache_stats(&f.db);
    assert_eq!(before.thumb_files, 2);
    assert_eq!(before.thumb_bytes, 384);
    assert_eq!(before.cover_files, 1);
    assert_eq!(before.cover_bytes, 512);
    assert_eq!(before.total_files, 3);
    assert_eq!(before.total_bytes, 896);

    let report = clear_cache_dirs(&f.db);
    assert_eq!(report.removed_files, 3);
    assert_eq!(report.freed_bytes, 896);
    assert_eq!(report.stats.thumb_files, 0);
    assert_eq!(report.stats.thumb_bytes, 0);
    assert_eq!(report.stats.cover_files, 0);
    assert_eq!(report.stats.cover_bytes, 0);
    assert_eq!(report.stats.total_files, 0);
    assert_eq!(report.stats.total_bytes, 0);
    assert!(thumb_dir.is_dir());
    assert!(cover_dir.is_dir());
    assert_eq!(fs::read(&f.db)?, db_bytes_before);
    Ok(())
}

#[cfg(feature = "stage1")]
#[test]
fn migration_v5_item_recipe_saves_lists_deletes_and_cascades() -> Result<()> {
    let f = Fixture::new();
    let mut db = open(&f.db)?;
    let ver: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    assert_eq!(ver, 5);

    fs::write(f.base.join("shot.jpg"), b"img")?;
    let (v, r) = scan::location(&f.base)?;
    scan::index(&mut db, &f.base, &v, &r)?;
    let item_id = page(&db, "", "photo", 0)?.rows[0].id;

    let recipe = r#"{"version":1,"exposure":20,"preset":"silver"}"#;
    save_recipe_db(&mut db, item_id, Some(recipe))?;
    let listed = list_recipes_db(&db)?;
    assert_eq!(listed.get(&item_id.to_string()).map(String::as_str), Some(recipe));

    // Delete via None
    save_recipe_db(&mut db, item_id, None)?;
    assert!(list_recipes_db(&db)?.is_empty());

    // Cascade delete when root is removed
    save_recipe_db(&mut db, item_id, Some(recipe))?;
    remove_root_db(&mut db, 1)?;
    assert!(list_recipes_db(&db)?.is_empty());
    Ok(())
}
