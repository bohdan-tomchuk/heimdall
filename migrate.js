// One-time: copy raw pages from the old per-source DBs into raw.db (INSERT ... SELECT, no re-download).
// Old DBs are only read. Re-running refuses if raw.db already has rows for the source.
import { DatabaseSync } from 'node:sqlite';

const SOURCES = (process.env.SOURCES ?? 'djinni,dou').split(',');
const db = new DatabaseSync(process.env.RAW_DB ?? 'raw.db');
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS raw (
    source TEXT NOT NULL,
    id INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    status INTEGER NOT NULL,   -- 200 job page, 404 no job, 299 200-but-not-a-job-page, other = gave up
    url TEXT,
    html BLOB,                 -- gzip
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (source, id, revision)
  ) WITHOUT ROWID`);

for (const s of SOURCES) {
  if (db.prepare('SELECT 1 FROM raw WHERE source = ? LIMIT 1').get(s)) { console.log(`${s}: already in raw.db, skip`); continue; }
  db.exec(`ATTACH '${s}.db' AS old`);
  db.prepare(`INSERT INTO raw SELECT ?, id, 1, status, url, html, fetched_at FROM old.raw`).run(s);
  // DOU discovery state travels with its raw pages.
  for (const { name, sql } of db.prepare(`SELECT name, sql FROM old.sqlite_master WHERE type = 'table' AND name IN ('urls', 'meta')`).all())
    db.exec(`${sql.replace('CREATE TABLE', 'CREATE TABLE main.')}; INSERT INTO main.${name} SELECT * FROM old.${name}`);
  db.exec('DETACH old');
  console.log(`${s}:`, db.prepare('SELECT count(*) n, sum(status = 200) ok FROM raw WHERE source = ?').get(s));
}
