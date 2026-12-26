CREATE TABLE IF NOT EXISTS item_recipe(
    item INTEGER PRIMARY KEY REFERENCES item(id) ON DELETE CASCADE,
    recipe_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

PRAGMA user_version=5;
