import { DatabaseSync } from "node:sqlite";
import { logger } from "../lib/logger.ts";

export interface FotoRow {
  img_id: number;
  path: string;
  name: string;
  bytes: number;
  dt_taken: string | null;
  dt_created: string | null;
  camera: string | null;
  lens: string | null;
  lat: number | null;
  lon: number | null;
  img_size: string | null;
  duration: string | null;
  md5: string | null;
}

// Image entry returned to the server — includes DB id for actions
export interface DbImage {
  id: number;
  fullPath: string;
  name: string;
}

// Sanity-check a SQL fragment from the params file. This is NOT what stops a fragment
// modifying the database — queryImages() runs it on a read-only connection
// (openDbReadOnly), so SQLite itself refuses any write. Do not re-add a
// keyword blacklist here: it used to reject `insert/update/delete/drop/alter/
// create` as words, which also rejected legitimate read-only fragments whose
// data contains one, e.g. `category='delete'` or `path LIKE '%to delete%'`.
//
// What remains is a usability guard. prepare() compiles only the first
// statement and silently discards the rest, so a fragment containing ';' would
// lose everything after it with no complaint — better to say so.
function checkSqlFragment(clause: string, label: string): void {
  if (clause.trim() === "") return;
  if (clause.includes(";")) {
    throw new Error(`${label} must be a single expression — remove the ';'`);
  }
}

// Fails if the file is missing rather than letting SQLite create an empty
// one: a wrong dbDir used to leave stray 0-byte photos3.db files behind and
// fail later with "no such table". Creating the database is collect's job.
export function openDb(dbPath: string): DatabaseSync {
  if (!fileExists(dbPath)) throw new Error(`Database not found: ${dbPath}`);
  const db = new DatabaseSync(dbPath);
  // Foreign keys are enforced per connection, so switch them on explicitly
  // rather than rely on the driver default (the sqlite3 CLI defaults to off).
  // actions/prov reference fotos(img_id). Under the current approach
  // (fotos.status='deleted') the fotos row stays put, so nothing is orphaned —
  // `PRAGMA foreign_key_check` is clean. Consequence: hard-deleting a fotos
  // row that still has actions/prov rows is refused, so a future purge of
  // status='deleted' rows must deal with those rows first.
  db.exec("PRAGMA foreign_keys = ON;");
  logger.info(`Opened database: ${dbPath}`);
  return db;
}

// Read-only handle, used for queries built from params-file fragments. SQLite
// refuses every write on this connection ("attempt to write a readonly
// database"), which is the real guard around hand-written SQL. No foreign_keys
// pragma: that setting only affects writes.
//
// Like openDb(), this does not create the file if it is missing — a bad
// dbDir/dbName fails loudly here instead of yielding an empty database.
export function openDbReadOnly(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  logger.debug(`Opened database read-only: ${dbPath}`);
  return db;
}

export function fileExists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

export interface LibraryCheck {
  reachable: boolean;
  folders: number;
  // One of the folders looked for, for the abort message.
  example: string | null;
}

// Is the image library there at all? True if at least one folder holding a
// status='ok' image exists (or there are no live images, so nothing to guard).
// The curate scripts call this once before a run and abort when it is false:
// that is the unmounted volume, the renamed image folder with stale
// fotos.path values, and — because fotos.path may be relative — the run
// started from the wrong directory. In each of those every file would
// otherwise look missing at once.
//
// It deliberately asks for only ONE folder: a folder the owner deleted on
// purpose must not stop a run, its files should be reported as gone.
//
// Read-only. Replaces the imageFolderPath param, which named a folder the
// scripts never actually read from and so could disagree with fotos.path.
export function checkLibrary(db: DatabaseSync): LibraryCheck {
  const rows = db.prepare(
    "SELECT DISTINCT path FROM fotos WHERE status = 'ok' ORDER BY path"
  ).all() as unknown as { path: string }[];
  const reachable = rows.length === 0 || rows.some((row) => {
    try {
      return Deno.statSync(row.path).isDirectory;
    } catch {
      return false;
    }
  });
  return { reachable, folders: rows.length, example: rows[0]?.path ?? null };
}

export interface QueryResult {
  images: DbImage[];
  totalFromDb: number;
}

// Queries the fotos table only — does not touch the filesystem or mutate
// catalog state. Missing files are noticed per image, when one is requested for
// display (slideshow.ts /api/imageInfo), or for the whole catalog by
// curate/validate.ts — never here.
//
// Takes the db *path*, not a handle, and opens its own read-only connection for
// the duration of the query: the whereClause/orderBy fragments come from
// the params file, and this way there is no writable handle for a caller to pass in
// by mistake. The caller keeps its own openDb() handle for prov/actions.
export function queryImages(dbPath: string, whereClause: string,
   maxFiles: number, orderBy = ""): QueryResult {

  checkSqlFragment(whereClause, "WHERE clause");
  checkSqlFragment(orderBy, "ORDER BY clause");

  // `status='deleted'` rows are treated as if they
  // were gone from the table (this replaced an older scheme that physically
  // moved rows into a separate `deleted` table). A CTE named `fotos` shadows
  // the real table for the entire query, so the params whereClause — and
  // any self-reference it makes, e.g. a correlated `FROM fotos b` for md5
  // dedup — only ever sees live rows, and needs no `status` filter of its own.
  const where = whereClause.trim() === "" ? "" : `WHERE ${whereClause}`;
  const order = orderBy.trim() === "" ? "" : `ORDER BY ${orderBy}`;
  const sql =
    `WITH fotos AS (SELECT * FROM main.fotos WHERE status = 'ok') ` +
    `SELECT img_id, path, name FROM fotos ${where} ${order} LIMIT ?`;

  logger.debug(`DB query: ${sql} [${maxFiles}]`);

  const db = openDbReadOnly(dbPath);
  let rows: FotoRow[];
  try {
    rows = db.prepare(sql).all(maxFiles) as unknown as FotoRow[];
  } finally {
    db.close();
  }

  const images: DbImage[] = rows.map((row) => ({
    id: row.img_id,
    fullPath: `${row.path}/${row.name}`,
    name: row.name,
  }));

  return { images, totalFromDb: images.length };
}

export interface ImageInfo {
  id: number;
  name: string;
  path: string;
  dtTaken: string | null;
  dtCreated: string | null;
  bytes: number | null;
  imgSize: string | null;
  camera: string | null;
  md5: string | null;
  // Only set for videos; shown on the "can't display" panel.
  duration: string | null;
}

export function getImageInfo(db: DatabaseSync, fotoId: number): ImageInfo | null {
  const stmt = db.prepare(
    "SELECT img_id, path, name, dt_taken, dt_created, bytes, img_size, camera, duration, md5 FROM fotos WHERE img_id = ?"
  );
  const row = stmt.get(fotoId) as FotoRow | undefined;
  if (!row) return null;

  return {
    id: row.img_id,
    name: row.name,
    path: `${row.path}/${row.name}`,
    dtTaken: row.dt_taken || null,
    dtCreated: row.dt_created || null,
    bytes: row.bytes ?? null,
    imgSize: row.img_size || null,
    camera: row.camera || null,
    md5: row.md5 || null,
    // `fotos` stores '-' rather than NULL for stills; normalize so callers
    // can just test for a value.
    duration: row.duration && row.duration !== '-' ? row.duration : null,
  };
}

// Delete marks. A photo is "marked for delete" when it has an `actions` row
// with action='delete', status='pending'. Slideshow's D key sets and clears
// the mark; curate/executeDeletions.ts carries it out.
export function isMarkedDelete(db: DatabaseSync, imgId: number): boolean {
  const row = db.prepare(
    "SELECT 1 FROM actions WHERE img_id = ? AND action = 'delete' AND status = 'pending'"
  ).get(imgId);
  return row !== undefined;
}

// Marking a photo that is already marked does nothing. Throws Error with a
// user-readable message if the photo is not live: curate may have deleted it
// while slideshow was still showing its old list, and a second delete action
// for one photo would break the 1-to-1 rule validate.ts checks.
export function markDelete(db: DatabaseSync, imgId: number): void {
  const foto = db.prepare("SELECT status FROM fotos WHERE img_id = ?")
    .get(imgId) as { status: string } | undefined;
  if (foto === undefined) {
    throw new Error(`No photo with img_id ${imgId}`);
  }
  if (foto.status !== "ok") {
    throw new Error(`img_id ${imgId} is already deleted`);
  }
  if (isMarkedDelete(db, imgId)) return;
  db.prepare(
    `INSERT INTO actions (action, status, status_dt, img_id)
     VALUES ('delete', 'pending', datetime('now'), ?)`
  ).run(imgId);
  logger.info(`Marked for delete, img_id=${imgId}`);
}

// Removes only the pending row. Finished deletes are history and stay.
export function unmarkDelete(db: DatabaseSync, imgId: number): void {
  const result = db.prepare(
    "DELETE FROM actions WHERE img_id = ? AND action = 'delete' AND status = 'pending'"
  ).run(imgId);
  if (Number(result.changes) > 0) {
    logger.info(`Delete mark removed, img_id=${imgId}`);
  }
}

export const PROV_TEXT_FIELDS = [
  "title", "subtitle", "place", "event_time", "subjects", "source", "shooter",
  "comment",
] as const;
export const PROV_RANK_FIELDS = ["photo_rank", "event_rank"] as const;

export interface ProvRow {
  img_id: number;
  title: string | null;
  subtitle: string | null;
  place: string | null;
  event_time: string | null;
  subjects: string | null;
  source: string | null;
  shooter: string | null;
  photo_rank: number | null;
  event_rank: number | null;
  comment: string | null;
}

export function getProv(db: DatabaseSync, imgId: number): ProvRow | null {
  const row = db.prepare("SELECT * FROM prov WHERE img_id = ?").get(imgId);
  return (row as unknown as ProvRow | undefined) ?? null;
}

// Saves the prov row for an image: insert or replace. Rules live here, not in
// the schema, so they can change without rebuilding the table:
//   - text is trimmed and blank becomes NULL
//   - a rank must be NULL or an integer 1-5 (the table has a CHECK as well;
//     this gives the caller a readable message instead of SQLite's)
//   - a row with every field NULL is not stored (and any existing row is
//     deleted) — "at least one non-id column"
// Returns "saved" or "deleted" ("deleted" also when there was nothing to
// delete). Throws Error with a user-readable message on a bad rank.
export function saveProv(
  db: DatabaseSync,
  imgId: number,
  fields: Record<string, unknown>,
): "saved" | "deleted" {
  const text: Record<string, string | null> = {};
  for (const f of PROV_TEXT_FIELDS) {
    const v = fields[f];
    const t = typeof v === "string" ? v.trim() : "";
    text[f] = t === "" ? null : t;
  }
  const rank: Record<string, number | null> = {};
  for (const f of PROV_RANK_FIELDS) {
    const v = fields[f];
    if (v === null || v === undefined || v === "") {
      rank[f] = null;
    } else if (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 5) {
      rank[f] = v;
    } else {
      throw new Error(`${f} must be a whole number from 1 to 5, or blank`);
    }
  }

  const allNull = Object.values(text).every((v) => v === null) &&
    Object.values(rank).every((v) => v === null);
  if (allNull) {
    deleteProv(db, imgId);
    return "deleted";
  }

  db.prepare(
    `INSERT OR REPLACE INTO prov
       (img_id, title, subtitle, place, event_time, subjects, source, shooter,
        photo_rank, event_rank, comment)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    imgId, text.title, text.subtitle, text.place, text.event_time, text.subjects, text.source,
    text.shooter, rank.photo_rank, rank.event_rank, text.comment,
  );
  logger.info(`Prov saved, img_id=${imgId}`);
  return "saved";
}

export function deleteProv(db: DatabaseSync, imgId: number): number {
  const deleted = Number(
    db.prepare("DELETE FROM prov WHERE img_id = ?").run(imgId).changes,
  );
  if (deleted > 0) logger.info(`Prov deleted, img_id=${imgId}`);
  return deleted;
}
