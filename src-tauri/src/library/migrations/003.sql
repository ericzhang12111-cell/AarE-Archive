ALTER TABLE media_case ADD COLUMN case_style TEXT
    CHECK(case_style IN ('rhine', 'lab'));

-- A bookmark belongs to a specific membership. Removing that track (including
-- unpicking it from case 1) removes the bookmark without touching other cases.
CREATE TABLE case_resume(
    case_id INTEGER PRIMARY KEY,
    item INTEGER NOT NULL,
    position_us INTEGER NOT NULL CHECK(position_us BETWEEN 0 AND 9007199254740991),
    FOREIGN KEY(case_id, item) REFERENCES member(case_id, item) ON DELETE CASCADE
);
PRAGMA user_version=3;
