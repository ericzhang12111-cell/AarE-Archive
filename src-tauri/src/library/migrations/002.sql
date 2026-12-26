-- Only current paths are unique. Retain displaced assets and their item IDs.
CREATE TABLE next_asset(
 id INTEGER PRIMARY KEY, root INTEGER NOT NULL REFERENCES root,
 path TEXT NOT NULL, kind TEXT NOT NULL, bytes INTEGER NOT NULL,
 modified TEXT NOT NULL, fingerprint TEXT NOT NULL, file_key TEXT,
 present INTEGER NOT NULL DEFAULT 1
);
INSERT INTO next_asset SELECT * FROM asset;
DROP TABLE asset;
ALTER TABLE next_asset RENAME TO asset;
CREATE UNIQUE INDEX live_path ON asset(root,path) WHERE present=1;
CREATE INDEX sample ON asset(fingerprint);
CREATE INDEX identity ON asset(root,file_key);
CREATE TRIGGER removed AFTER DELETE ON asset BEGIN
 DELETE FROM search WHERE rowid=old.id;
END;
CREATE TRIGGER added AFTER INSERT ON asset BEGIN
 INSERT INTO search(rowid,path) VALUES(new.id,new.path);
END;
CREATE TRIGGER renamed AFTER UPDATE OF path ON asset WHEN old.path <> new.path BEGIN
 DELETE FROM search WHERE rowid=old.id;
 INSERT INTO search(rowid,path) VALUES(new.id,new.path);
END;
PRAGMA user_version=2;
