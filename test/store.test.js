import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApp, ensureApp } from '../src/storage/store.js';
import { candidates } from '../src/outreach/outreach.js';
import { settleUndecided } from '../src/applications/notion.js';

const rows = (db, sql) => db.prepare(sql).all().map((r) => ({ ...r }));
const schema = (db) => rows(db, 'SELECT name, sql FROM sqlite_master ORDER BY name');

test('a fresh database is ready for every process, no mail pass needed first', async () => {
  const app = openApp(':memory:');
  A.deepEqual(candidates(app, { blocked: new Set() }), []);
  app.exec("INSERT INTO cards VALUES ('djinni', 1, 10); INSERT INTO notion_pages VALUES ('djinni', 1, 'pg1', 'Нова', 'h')");
  const notion = async () => ({ properties: { Status: { select: { name: 'Нова' } } } });
  const r = await settleUndecided(app, notion);
  A.equal(r.failed, 0);
  A.equal(r.skipped, 1);
});

test('an old database is upgraded in place, once', () => {
  const app = new DatabaseSync(':memory:');
  app.exec(`CREATE TABLE jobs (source TEXT, id INTEGER, title TEXT, PRIMARY KEY (source, id));
    CREATE TABLE live (source TEXT NOT NULL, id INTEGER NOT NULL, url TEXT NOT NULL, state TEXT NOT NULL, silent INTEGER NOT NULL, discovered_at TEXT NOT NULL, PRIMARY KEY (source, id)) WITHOUT ROWID;
    CREATE TABLE board_state (source TEXT NOT NULL, board TEXT NOT NULL, first_pass TEXT, last_pass TEXT, on_list INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (source, board)) WITHOUT ROWID;
    INSERT INTO jobs VALUES ('djinni', 1, 'Node dev');
    INSERT INTO live VALUES ('djinni', 1, 'u', 'done', 0, 't');
    INSERT INTO board_state (source, board) VALUES ('lever', 'acme')`);
  ensureApp(app);
  A.deepEqual(rows(app, 'SELECT title, apply_form, recruiter_url FROM jobs'), [{ title: 'Node dev', apply_form: null, recruiter_url: null }]);
  A.deepEqual(rows(app, 'SELECT url, board FROM live'), [{ url: 'u', board: null }]);
  A.deepEqual(rows(app, 'SELECT board, last_try FROM board_state'), [{ board: 'acme', last_try: null }]);
  const before = schema(app);
  ensureApp(app);
  A.deepEqual(schema(app), before);
});

test('board_state is seeded from the boards known to live only when the table is new', () => {
  const app = openApp(':memory:');
  const boards = () => rows(app, 'SELECT source, board FROM board_state');
  app.exec("DROP TABLE board_state; INSERT INTO live VALUES ('lever', 'a', 'u', 'done', 1, 't', 'acme'), ('djinni', 1, 'u', 'done', 0, 't', NULL)");
  ensureApp(app);
  A.deepEqual(boards(), [{ source: 'lever', board: 'acme' }]);
  app.exec("INSERT INTO live VALUES ('lever', 'b', 'u', 'done', 1, 't', 'other')");
  ensureApp(app);
  A.deepEqual(boards(), [{ source: 'lever', board: 'acme' }]);
});

test('no module but the storage one (and DOU discovery, for raw.db) creates tables', () => {
  const src = new URL('../src/', import.meta.url);
  const owners = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.js') && readFileSync(new URL(f, src), 'utf8').includes('CREATE TABLE'));
  A.deepEqual(owners.sort(), ['sources/drivers/dou.js', 'storage/store.js']);
});

test('two connections open the same file', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'store-')), 'app.db');
  const a = openApp(file), b = openApp(file);
  A.deepEqual(schema(b), schema(a));
  a.close(); b.close();
});
