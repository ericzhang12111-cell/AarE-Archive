CREATE TABLE asset_meta(
    asset INTEGER PRIMARY KEY REFERENCES asset(id) ON DELETE CASCADE,
    title TEXT,
    artist TEXT,
    album TEXT,
    album_artist TEXT,
    track_no INTEGER,
    disc_no INTEGER,
    year INTEGER,
    genre TEXT,
    duration_us INTEGER,
    sample_rate INTEGER,
    channels INTEGER,
    bit_depth INTEGER,
    rg_track_gain REAL,
    rg_track_peak REAL,
    rg_album_gain REAL,
    rg_album_peak REAL,
    camera_make TEXT,
    camera_model TEXT,
    lens TEXT,
    captured_at TEXT,
    width INTEGER,
    height INTEGER
);
CREATE INDEX asset_meta_year_idx ON asset_meta(year);
CREATE INDEX asset_meta_artist_idx ON asset_meta(artist);
CREATE INDEX asset_meta_camera_idx ON asset_meta(camera_model);

CREATE TABLE cue_sheet(
    id INTEGER PRIMARY KEY,
    root INTEGER NOT NULL REFERENCES root(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    modified TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    album_title TEXT,
    album_performer TEXT,
    year INTEGER,
    present INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX cue_sheet_live_path ON cue_sheet(root, path) WHERE present=1;

CREATE TABLE item_slice(
    item INTEGER PRIMARY KEY REFERENCES item(id) ON DELETE CASCADE,
    cue_sheet INTEGER NOT NULL REFERENCES cue_sheet(id) ON DELETE CASCADE,
    track_no INTEGER NOT NULL,
    title TEXT NOT NULL,
    artist TEXT,
    album TEXT,
    year INTEGER,
    start_ticks INTEGER NOT NULL CHECK(start_ticks >= 0),
    end_ticks INTEGER CHECK(end_ticks IS NULL OR end_ticks > start_ticks),
    timebase_den INTEGER NOT NULL DEFAULT 75 CHECK(timebase_den > 0),
    rg_track_gain REAL,
    rg_track_peak REAL,
    UNIQUE(cue_sheet, track_no)
);

CREATE VIRTUAL TABLE item_search USING fts5(path, title, artist, album, camera, year_text, tokenize='trigram');

CREATE TRIGGER item_removed AFTER DELETE ON item BEGIN
    DELETE FROM item_search WHERE rowid=old.id;
END;

INSERT INTO item_search(rowid, path, title, artist, album, camera, year_text)
SELECT x.item, a.path, '', '', '', '', ''
FROM item_asset x
JOIN asset a ON a.id = x.asset
WHERE x.role = 'primary';

PRAGMA user_version=4;
