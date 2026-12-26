CREATE TABLE volume(id TEXT PRIMARY KEY);
CREATE TABLE root(
 id INTEGER PRIMARY KEY, volume TEXT NOT NULL REFERENCES volume,
 relative TEXT NOT NULL, mount TEXT NOT NULL, online INTEGER NOT NULL,
 UNIQUE(volume,relative)
);
CREATE TABLE asset(
 id INTEGER PRIMARY KEY, root INTEGER NOT NULL REFERENCES root,
 path TEXT NOT NULL, kind TEXT NOT NULL, bytes INTEGER NOT NULL,
 modified TEXT NOT NULL, fingerprint TEXT NOT NULL, file_key TEXT,
 present INTEGER NOT NULL DEFAULT 1, UNIQUE(root,path)
);
CREATE INDEX sample ON asset(fingerprint);
CREATE INDEX identity ON asset(root,file_key);
CREATE TABLE item(id INTEGER PRIMARY KEY);
CREATE TABLE item_asset(
 item INTEGER NOT NULL REFERENCES item, asset INTEGER NOT NULL REFERENCES asset,
 role TEXT NOT NULL, PRIMARY KEY(item,asset)
);
CREATE INDEX by_asset ON item_asset(asset);
CREATE TABLE media_case(id INTEGER PRIMARY KEY, title TEXT NOT NULL);
INSERT INTO media_case VALUES(1,'精选');
CREATE TABLE member(
 case_id INTEGER NOT NULL REFERENCES media_case, item INTEGER NOT NULL REFERENCES item,
 sort_key INTEGER NOT NULL, PRIMARY KEY(case_id,item)
);
CREATE TABLE exclusion(
 case_id INTEGER NOT NULL REFERENCES media_case, item INTEGER NOT NULL REFERENCES item,
 PRIMARY KEY(case_id,item)
);
CREATE VIRTUAL TABLE search USING fts5(path, tokenize='trigram');
CREATE TRIGGER added AFTER INSERT ON asset BEGIN
 INSERT INTO search(rowid,path) VALUES(new.id,new.path);
END;
CREATE TRIGGER renamed AFTER UPDATE OF path ON asset WHEN old.path <> new.path BEGIN
 DELETE FROM search WHERE rowid=old.id;
 INSERT INTO search(rowid,path) VALUES(new.id,new.path);
END;
PRAGMA user_version=1;
