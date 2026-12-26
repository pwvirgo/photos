# slideshow/

Fullscreen viewer for the photo catalog. Deno backend, vanilla JS frontend.
Displays images, cycles through them automatically, lets you record
provenance (title, place, when, subjects, source, shooter, ranks, comment),
and lets you mark photos for deletion. It **inserts, updates, and deletes**
rows in `prov`, and **inserts and deletes** pending deletes in `actions`. It
never writes `fotos` and never touches an image file.

See the write-scope table in the root `CLAUDE.md` for the full picture.

## Running

```bash
cd slideshow
deno run --allow-read --allow-net --allow-write slideshow.ts --params=params_slideshow.json
```

Opens at `http://localhost:8000`. Run from this directory — `slideshow.ts`
serves `./static/*` and `logger.ts` writes `slideshow.log` (named after this module) relative to the
current working directory, per the "run each module from its own directory"
decision.

## Keys

Press `Esc` in the viewer for the full list.

- `I` — Info panel, read-only: off → left side → bottom strip → off. Shows
  every `prov` column (Title, Subtitle, Place, When, Subjects, Source,
  Shooter, Photo rank, Event rank), then img_id, Camera, Taken, File size,
  Image size, then Path, and Comment last. Comment wraps (8 lines on the
  left, 2 in the bottom strip). The photo shrinks to fit beside/above it, so
  nothing covers it. Layout lives in `styles.css` under `body.info-left` /
  `body.info-bottom`.

The keys that write to the db:

- `D` — mark the photo for deletion, or remove the mark. A red badge shows on
  marked photos. The file stays where it is until you run `curate` (see
  `curate/README.md`). On a "Photo missing" slide, use it only if you deleted
  the file, not if you moved it.
- `E` — Provenance form for the image on screen: create, edit, or delete its
  `prov` row. It overlays the photo, pre-fills from the saved row, and closes
  on Save (or Enter in a one-line field); `Esc` or Cancel closes without
  saving. Delete asks for confirmation. Saving with every field blank deletes
  the row. Drag the heading to move the form.
  **Copy** stores the form as it stands (unsaved edits included); **Paste**
  fills a later photo's form from it. Both skip Photo rank and Comment. The
  copy lasts as long as the browser tab; nothing is saved until Save.
  Keys: Option/Alt+C Copy, Option/Alt+V Paste, Cmd/Ctrl+Enter Save from any
  field (including Subtitle and Comment), Esc Cancel. Buttons show the keys.

## Files

- **`slideshow.ts`** — the HTTP server (`Deno.serve()`, port 8000). Imports
  shared code from `../lib/` (`params.ts`, `logger.ts`) and database access
  from `../dbase/db.ts`. Besides the image routes it serves
  `/api/prov/<img_id>` (GET the row, PUT to save, DELETE to remove) and
  `/api/deleteMark/<img_id>` (PUT to mark, DELETE to remove the mark).
- **`static/`** — frontend: `slides.html`/`app.js` (the viewer), `params.html`/
  `params.js` (the params page), `styles.css`.
- **`params_slideshow.json`** — this module's params file (query,
  timing, log level). The database location is shared by every module and
  lives in `../params_shared.json`; image locations come from `fotos.path`.
