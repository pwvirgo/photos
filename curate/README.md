# curate/

Deletes the photos marked for deletion, and checks that the db and the files on
disk agree. `curate` is the only code in this project that moves or destroys
image files.

## Marking photos

Either press `D` in slideshow (press it again to remove the mark), or add a row
to `actions` by hand with `action='delete'` and `status='pending'`. `curate`
treats both the same. Marking does nothing to the file.

To add a row by hand:

```sql
INSERT INTO actions (action, status, status_dt, img_id)
SELECT 'delete', 'pending', datetime('now'), img_id
  FROM fotos
 WHERE img_id = <img_id> AND status = 'ok';
```

Keep `status = 'ok'`: it skips photos that are already deleted, which would
otherwise end up with two finished deletes and fail check 1 below. To mark
several photos, change the `img_id` condition. If any of them is already marked,
the db rejects the whole statement and none are added.

## Deleting the marked photos

### Step 1: cd to this folder

```bash
cd ~/a/projects/photos/curate
```

### Step 2: Check that the db and the disk agree

```bash
deno run --allow-read --allow-write validate.ts
```

### Step 3: Delete

Dry run, then one photo, then the rest:

```bash
deno run --allow-read --allow-write executeDeletions.ts --verbose
deno run --allow-read --allow-write executeDeletions.ts --execute --limit 1
deno run --allow-read --allow-write executeDeletions.ts --execute
```

Each file moves to the trash folder as `<stem>_<img_id><ext>`,
`fotos.status` becomes `'deleted'`, and the action becomes `done`.
`--verbose` prints a line per photo. The trash folder is `trashDir` in
`../params_shared.json` (default `<dbDir>/trash`).

### Step 4: Check again

Repeat step 2. Empty the trash by hand when you are sure.

## Reviewing marked photos first

To see only the marked photos, use this `whereClause` on slideshow's Params
page, then restart slideshow:

```sql
img_id IN (SELECT img_id FROM actions WHERE action = 'delete' AND status = 'pending')
```

Or list them:

```bash
sqlite3 -init /dev/null -batch ~/a/projects/photos_now/photos4.db \
  "SELECT img_id, path, name FROM vaction WHERE action = 'delete' AND a_status = 'pending';"
```

## What `validate.ts` checks

It changes nothing. Exit code 0 if all three pass, 1 otherwise.

1. finished delete actions (`done` or `gone`) and `fotos.status='deleted'` rows
   agree 1 to 1
2. every deleted row has no file on disk
3. every live row has a file on disk

If check 3 fails, the file was deleted, moved or renamed by hand:

- **Deleted:** press `D` on its "Photo missing" slide, then do step 3. With no
  file to move, the action ends as `gone` instead of `done`.
- **Moved or renamed:** do **not** mark it. That would record a photo you still
  have as deleted. Correct `fotos.path` / `fotos.name` instead.

## Undoing a deletion

Possible until you empty the trash:

```bash
mv "<trashDir>/<stem>_<img_id><ext>" "<fotos.path>/<name>"
```

```sql
UPDATE fotos   SET status = 'ok' WHERE img_id = <img_id>;
UPDATE actions SET status = 'failed', status_dt = datetime('now'),
       info = COALESCE(info || ' | ', '') || 'undone'
 WHERE img_id = <img_id> AND action = 'delete' AND status = 'done';
```

## Files

| File | Role |
|------|------|
| `validate.ts` | Checks the db against the disk. Read-only. |
| `executeDeletions.ts` | Moves marked files to the trash; updates `actions` and `fotos.status`. Dry run unless `--execute`. |
| `curate.log` | Everything both scripts print, appended. |
