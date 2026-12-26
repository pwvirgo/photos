/* document status of images as they are edited */

CREATE TABLE fotos (
    img_id      INTEGER PRIMARY KEY AUTOINCREMENT,
    path        TEXT,
    name        TEXT,
    status      TEXT CHECK(status IN ('ok','deleted')) DEFAULT 'ok',
    bytes       INTEGER,
    dt_taken    TEXT,
    dt_created  TEXT,
    camera      TEXT,
    lens        TEXT,
    lat         REAL,
    lon         REAL,
    img_size    TEXT,
    duration    TEXT,
    md5         TEXT
);

-- Facts about an image. One row per image. Text columns are
-- NULL when blank; "at least one non-id column" is enforced in db.ts, saveProv().
CREATE TABLE prov (
    img_id      INTEGER PRIMARY KEY REFERENCES fotos(img_id),
    title       TEXT,   -- short label, up to 64 chars
    subtitle    TEXT,   -- longer description
    place       TEXT,
    event_time  TEXT,
    subjects    TEXT,
    source      TEXT,
    shooter     TEXT,
    photo_rank  INTEGER CHECK(photo_rank BETWEEN 1 AND 5),
    event_rank  INTEGER CHECK(event_rank BETWEEN 1 AND 5),
    comment     TEXT
);

-- action/status use CHECK for now as a fixed vocabulary; may become lookup
-- tables later if the set of values needs to grow without editing this schema.
CREATE TABLE actions (
    action_id   INTEGER PRIMARY KEY AUTOINCREMENT,
    action      TEXT CHECK(action IN ('mv','delete','rotate','resize','crop','edit','other')),
    info        TEXT,
    request_dt  TEXT DEFAULT (datetime('now')),
    status_dt   TEXT,
    status      TEXT CHECK(status IN ('done','pending','failed','gone')) DEFAULT 'pending',
    img_id      INTEGER,
    FOREIGN KEY (img_id) REFERENCES fotos(img_id)
);

CREATE INDEX idx_actions_img_id ON actions(img_id);

-- At most one pending delete per photo (slideshow's D key).
CREATE UNIQUE INDEX idx_one_pending_delete ON actions(img_id)
    WHERE action = 'delete' AND status = 'pending';

CREATE VIEW vaction AS
SELECT a.action, a.status as a_status, 
    substr(a.status_dt,1,10) as a_status_dt,
    f.status as f_status, f.path, f.name,
    f.img_id 
FROM actions a
LEFT JOIN fotos f ON f.img_id = a.img_id;
