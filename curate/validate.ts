// curate/validate.ts
//
// Auditor for three invariants between fotos/actions and the files on disk:
//
//   1. actions rows with action='delete', status IN ('done','gone') and
//      fotos.status='deleted' rows agree 1 to 1: each such action's img_id
//      is marked deleted, and each deleted row has exactly one such action
//   2. every fotos.status='deleted' row has no file at its path/name
//   3. every fotos.status!='deleted' row has a file at its path/name
//
// Checks every row every time and changes nothing: the db is opened read-only.
// A live row whose file is missing (check 3) needs a person to decide whether
// the file was deleted, moved or renamed. See README.md.
//
// The db file comes from params_shared.json at the project root
// (dbDir/dbName), found whatever the current directory is; there is no
// --params file.
//
// Prints row counts for fotos/actions first, as context only. Everything
// printed is also appended to curate.log (relative to the current directory,
// so run from curate/), the same log executeDeletions.ts writes to. Exit code
// 0 if all three checks pass, 1 otherwise (also 1 if given any argument, or if
// the image library looks unavailable).
// ==========================================
// Run from curate/ (paths resolve from the current directory):
//   deno run --allow-read --allow-write validate.ts
// (--allow-write is for curate.log)
// ==========================================

import { loadParams, ParamsError, dbFile } from "../lib/params.ts";
import {
  openDbReadOnly,
  fileExists,
  checkLibrary,
} from "../dbase/db.ts";
import { logger } from "../lib/logger.ts";

interface ActionMismatchRow {
  action_id: number;
  img_id: number;
  foto_status: string | null;
}

interface DuplicateActionRow {
  img_id: number;
  n: number;
  action_ids: string;
}

interface FotoRow {
  img_id: number;
  path: string;
  name: string;
}

const LOG_PATH = logger.logFile();
const encoder = new TextEncoder();
let logFile: Deno.FsFile | null = null;

// Print to the screen and append to curate.log.
function say(msg = ""): void {
  console.log(msg);
  try {
    logFile ??= Deno.openSync(LOG_PATH, { create: true, append: true, write: true });
    logFile.writeSync(encoder.encode(msg + "\n"));
  } catch (err) {
    logger.warn(`validate: cannot write ${LOG_PATH}: ${err instanceof Error ? err.message : err}`);
  }
}

async function main(): Promise<void> {
  if (Deno.args.length > 0) {
    say(`ABORT — validate.ts takes no arguments (got: ${Deno.args.join(" ")})`);
    Deno.exit(1);
  }

  const params = await loadParams();
  logger.setLogLevel(params.logLevel);
  const dbPath = dbFile(params);

  say("");
  say(`=== validate.ts ===`);
  say(`run_at ${new Date().toLocaleString()}`);
  say(`db ${dbPath}\n`);

  const db = openDbReadOnly(dbPath);

  // Library guard: without this, every live row's file would look missing
  // at once, and Check 3 would report a wall of false violations.
  const library = checkLibrary(db);
  if (!library.reachable) {
    say(`ABORT — none of the ${library.folders} image folder(s) in fotos.path exist, e.g. ${library.example}`);
    say(`The library looks unavailable (volume not mounted, stale paths, or wrong directory: ${Deno.cwd()}). No checks were run and nothing was changed.`);
    logger.error(`validate: no image folder in fotos.path exists, aborted (e.g. ${library.example})`);
    db.close();
    Deno.exit(1);
  }

  let overallPass = true;

  try {
    // Row counts: context for the checks below, not a check themselves.
    const counts = db.prepare(
      `SELECT
         (SELECT COUNT(*) FROM fotos) AS fotos,
         (SELECT COUNT(*) FROM fotos WHERE status = 'deleted') AS fotos_deleted,
         (SELECT COUNT(*) FROM actions) AS actions,
         (SELECT COUNT(*) FROM actions WHERE action = 'delete' AND status = 'pending') AS actions_pending`
    ).get() as Record<string, number>;
    say(`row counts:`);
    say(`fotos:   ${counts.fotos},  ${counts.fotos_deleted} are status='deleted'`);
    say(`actions: ${counts.actions},  action='delete' and status='pending': ${counts.actions_pending}\n`);

    // Check 1: done/gone delete actions and fotos.status='deleted' pair up 1 to 1.
    say(`--- Check 1: done/gone delete actions and fotos.status='deleted' agree 1 to 1 ---`);
    // LEFT JOIN so an action whose img_id has no fotos row is caught too.
    const mismatches = db.prepare(
      `SELECT a.action_id, a.img_id, f.status AS foto_status
       FROM actions a LEFT JOIN fotos f ON f.img_id = a.img_id
       WHERE a.action = 'delete' AND a.status IN ('done','gone')
         AND (f.status IS NULL OR f.status != 'deleted')
       ORDER BY a.action_id`
    ).all() as unknown as ActionMismatchRow[];
    const unbacked = db.prepare(
      `SELECT f.img_id FROM fotos f
       WHERE f.status = 'deleted' AND NOT EXISTS (
         SELECT 1 FROM actions a
         WHERE a.img_id = f.img_id AND a.action = 'delete' AND a.status IN ('done','gone'))
       ORDER BY f.img_id`
    ).all() as unknown as { img_id: number }[];
    const duplicates = db.prepare(
      `SELECT img_id, COUNT(*) AS n, GROUP_CONCAT(action_id) AS action_ids
       FROM actions WHERE action = 'delete' AND status IN ('done','gone')
       GROUP BY img_id HAVING COUNT(*) > 1 ORDER BY img_id`
    ).all() as unknown as DuplicateActionRow[];
    const checked1 = (db.prepare(
      `SELECT COUNT(*) AS n FROM actions WHERE action = 'delete' AND status IN ('done','gone')`
    ).get() as { n: number }).n;
    const deleted1 = (db.prepare(
      `SELECT COUNT(*) AS n FROM fotos WHERE status = 'deleted'`
    ).get() as { n: number }).n;
    for (const row of mismatches) {
      const found = row.foto_status === null ? "no fotos row" : `fotos.status='${row.foto_status}'`;
      say(`FAIL       action_id=${row.action_id} img_id=${row.img_id} — ${found}, expected 'deleted'`);
    }
    for (const row of unbacked) {
      say(`FAIL       img_id=${row.img_id} — fotos.status='deleted' but no done/gone delete action`);
    }
    for (const row of duplicates) {
      say(`FAIL       img_id=${row.img_id} — deleted once but has ${row.n} completed (done/gone) delete actions (action_id ${row.action_ids}); expected exactly 1.`);
    }
    const violations1 = mismatches.length + unbacked.length + duplicates.length;
    const pass1 = violations1 === 0;
    overallPass &&= pass1;
    say(`${checked1} done/gone delete action(s) and ${deleted1} deleted row(s) checked; ${violations1} violation(s).`);
    say(pass1 ? "Check 1: PASS" : "Check 1: FAIL");

    // Check 2: deleted rows have no file on disk.
    say(`\n--- Check 2: fotos.status='deleted' rows have no file on disk ---`);
    const deletedRows = db.prepare(
      "SELECT img_id, path, name FROM fotos WHERE status = 'deleted' ORDER BY img_id"
    ).all() as unknown as FotoRow[];
    let deleted2Violations = 0;
    for (const row of deletedRows) {
      const fullPath = `${row.path}/${row.name}`;
      if (fileExists(fullPath)) {
        deleted2Violations++;
        say(`FAIL       img_id=${row.img_id} — status='deleted' but file still present: ${fullPath}`);
      }
    }
    const pass2 = deleted2Violations === 0;
    overallPass &&= pass2;
    say(`${deletedRows.length} deleted row(s) checked; ${deleted2Violations} violation(s).`);
    say(pass2 ? "Check 2: PASS" : "Check 2: FAIL");

    // Check 3: live rows have a file on disk.
    say(`\n--- Check 3: fotos.status!='deleted' rows have a file on disk ---`);
    const liveRows = db.prepare(
      "SELECT img_id, path, name FROM fotos WHERE status != 'deleted' ORDER BY img_id"
    ).all() as unknown as FotoRow[];
    let live3Violations = 0;
    for (const row of liveRows) {
      const fullPath = `${row.path}/${row.name}`;
      if (!fileExists(fullPath)) {
        live3Violations++;
        say(`FAIL       img_id=${row.img_id} — status is live but file missing: ${fullPath}`);
      }
    }
    const pass3 = live3Violations === 0;
    overallPass &&= pass3;
    say(`${liveRows.length} live row(s) checked; ${live3Violations} violation(s).`);
    say(pass3 ? "Check 3: PASS" : "Check 3: FAIL");
  } finally {
    db.close();
  }

  say(`\n=== Overall: ${overallPass ? "PASS" : "FAIL"} ===`);
  if (!overallPass) Deno.exit(1);
}

main().catch((error) => {
  // Exit 1 on a bad start rather than reporting on half-loaded settings.
  // A ParamsError has already said its piece; anything else has not.
  if (!(error instanceof ParamsError)) console.error(error);
  Deno.exit(1);
});
