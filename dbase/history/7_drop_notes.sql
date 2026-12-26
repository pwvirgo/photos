-- 7_drop_notes.sql
--
-- Drops the `notes` table and its view `vnote`. Slideshow's D key now writes
-- a pending delete straight into `actions`, and `prov` holds the facts about
-- a photo, so nothing uses `notes` any more. Also adds a unique index: at
-- most one pending delete per photo.
--
-- Stop slideshow, back up the db, then run this once, from any directory:
--   DB=~/a/projects/photos_now/photos4.db
--   sqlite3 -init /dev/null -batch $DB ".backup '$DB.bak-before-drop-notes'"
--   sqlite3 -init /dev/null -batch $DB < 7_drop_notes.sql
--
-- It is all or nothing. If `notes` still has rows it stops with "CHECK
-- constraint failed: notes_must_be_empty" and changes nothing.

.bail on

BEGIN;

CREATE TEMP TABLE guard (
    n INTEGER CONSTRAINT notes_must_be_empty CHECK (n = 0)
);
INSERT INTO guard SELECT COUNT(*) FROM notes;
DROP TABLE guard;

DROP VIEW IF EXISTS vnote;
DROP TABLE notes;       -- its index goes with it

CREATE UNIQUE INDEX idx_one_pending_delete ON actions(img_id)
    WHERE action = 'delete' AND status = 'pending';

COMMIT;

SELECT 'notes dropped; tables now: ' || group_concat(name, ', ')
FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%';
