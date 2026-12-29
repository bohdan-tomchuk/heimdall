// The only owner of the database schema (app.db and raw.db): opening a database makes it ready (see docs/adr/0001).
// Imports nothing from the project.
import { DatabaseSync } from 'node:sqlite';

export const COLS = ['source', 'id', 'url', 'title', 'company', 'company_slug', 'category', 'category_parent', 'is_active', 'from_archive', 'date', 'date_published',
  'date_updated', 'date_estimated', 'ld_date_posted', 'valid_through', 'salary_raw', 'salary_min', 'salary_max', 'salary_currency',
  'salary_usd_min', 'salary_usd_max', 'salary_level', 'experience_years', 'experience_raw', 'experience_strict', 'work_format',
  'location', 'office', 'languages', 'employment', 'domain', 'company_type', 'test_task', 'badges', 'recruiter_activity', 'views', 'applicants',
  'skills', 'skills_years', 'requirements_found', 'stack_tier', 'backend_hits', 'frontend_hits', 'grade', 'grade_source', 'in_export', 'description', 'fetched_at', 'apply_form', 'apply_url', 'board', 'closed_at', 'closed_estimated', 'checked_at', 'recruiter_name', 'recruiter_url'];
const INT_COLS = new Set(['is_active', 'from_archive', 'requirements_found', 'salary_min', 'salary_max', 'salary_usd_min', 'salary_usd_max', 'salary_level', 'experience_years',
  'experience_strict', 'test_task', 'views', 'applicants', 'in_export', 'closed_estimated']);
const JOB_COLUMNS = COLS.map((c) => (INT_COLS.has(c) ? `${c} INTEGER` : c));

export const JOBS_INSERT = `INSERT OR REPLACE INTO jobs VALUES (${COLS.map(() => '?').join(', ')})`;
const toSql = (v) => (v == null ? null : typeof v === 'object' ? JSON.stringify(v) : v);
export const jobValues = (j) => COLS.map((c) => toSql(j[c]));

const RAW_TABLE = `CREATE TABLE IF NOT EXISTS raw (
  source TEXT NOT NULL,
  id INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,  -- always 1 until live mode re-fetches changed pages
  status INTEGER NOT NULL,   -- 200 job page, 404 no job, 299 200-but-not-a-job-page, other = gave up (retried on next start)
  url TEXT,
  html BLOB,                 -- gzip
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (source, id, revision)
) WITHOUT ROWID`;

const APP_TABLES = `
-- Vacancies
CREATE TABLE IF NOT EXISTS jobs (${JOB_COLUMNS.join(', ')}, PRIMARY KEY (source, id));

-- Live pass and company boards
CREATE TABLE IF NOT EXISTS live (
  source TEXT NOT NULL, id INTEGER NOT NULL, url TEXT NOT NULL,
  state TEXT NOT NULL,       -- discovered | fetched | ready | sent | done
  silent INTEGER NOT NULL,   -- 1 = first pass: no Card
  discovered_at TEXT NOT NULL,
  board TEXT,                -- company board slug (null for site Sources)
  PRIMARY KEY (source, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS live_pass (source TEXT PRIMARY KEY, ok_at TEXT NOT NULL) WITHOUT ROWID;
-- Company boards that have been through a pass. on_list = 0: dropped from the Owner's list, its Vacancies frozen.
CREATE TABLE IF NOT EXISTS board_state (source TEXT NOT NULL, board TEXT NOT NULL, first_pass TEXT, last_pass TEXT, on_list INTEGER NOT NULL DEFAULT 1, last_try TEXT, PRIMARY KEY (source, board)) WITHOUT ROWID;

-- Cards
-- A sent Card's Telegram message, and the Twins folded into it ("also on <Source>").
CREATE TABLE IF NOT EXISTS cards (
  source TEXT NOT NULL, id INTEGER NOT NULL, message_id INTEGER NOT NULL,
  PRIMARY KEY (source, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS card_twins (
  card_source TEXT NOT NULL, card_id INTEGER NOT NULL, source TEXT NOT NULL, id INTEGER NOT NULL,
  PRIMARY KEY (source, id)) WITHOUT ROWID;
-- One row per Vacancy the LLM answered for: the full section C result (analytics), model and prompt version.
-- result NULL = the answer stayed invalid after the retry; the Card goes without Assessments for good.
CREATE TABLE IF NOT EXISTS assessments (
  source TEXT NOT NULL, id INTEGER NOT NULL, model TEXT, prompt_version TEXT NOT NULL,
  raw TEXT, result TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (source, id)) WITHOUT ROWID;

-- Owner actions under a Card
CREATE TABLE IF NOT EXISTS applications (
  source TEXT NOT NULL, id INTEGER NOT NULL, stage TEXT NOT NULL, final_text TEXT, created_at TEXT NOT NULL, PRIMARY KEY (source, id));
CREATE TABLE IF NOT EXISTS dismissals (
  source TEXT NOT NULL, id INTEGER NOT NULL, reason TEXT, created_at TEXT NOT NULL, PRIMARY KEY (source, id));
-- Regenerated Drafts: one row per Card message (a new one replaces the previous), or per separate message for Drafts sent before the Draft moved into the Card.
CREATE TABLE IF NOT EXISTS redrafts (
  source TEXT NOT NULL, id INTEGER NOT NULL, message_id INTEGER NOT NULL PRIMARY KEY,
  draft TEXT NOT NULL, comment TEXT, model TEXT, prompt_version TEXT NOT NULL, raw TEXT, created_at TEXT NOT NULL);

-- Publisher info cache
CREATE TABLE IF NOT EXISTS companies (
  source TEXT NOT NULL, slug TEXT NOT NULL, info TEXT NOT NULL, fetched_at TEXT NOT NULL,
  PRIMARY KEY (source, slug)) WITHOUT ROWID;

-- Recruiters and outreach
CREATE TABLE IF NOT EXISTS recruiters (
  source TEXT NOT NULL,
  id INTEGER NOT NULL,
  message_id INTEGER,
  result TEXT,
  model TEXT,
  prompt_version TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (source, id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS outreach (
  company TEXT PRIMARY KEY,  -- normCompany key
  source TEXT NOT NULL, id NOT NULL,  -- the company's latest Segment Vacancy, the recruiter search runs on it
  state TEXT NOT NULL,       -- none (no recruiter found) | queued | invited (bare invite, message waits for the accept) | noted (invite with the note) | messaged | skipped | dropped (never accepted)
  name TEXT, url TEXT, role TEXT, others TEXT, note TEXT, message TEXT,  -- the top recruiter; others = the runners-up, one per line
  message_id INTEGER, created_at TEXT NOT NULL, invited_at TEXT, messaged_at TEXT,
  notion_page_id TEXT, notion_hash TEXT) WITHOUT ROWID;

-- Correspondence Journal
CREATE TABLE IF NOT EXISTS messages (
  channel TEXT NOT NULL, ext_id TEXT NOT NULL, thread_id TEXT, direction TEXT NOT NULL, counterpart TEXT, subject TEXT, body TEXT,
  sent_at TEXT NOT NULL, link TEXT, card_source TEXT, card_id INTEGER, event TEXT, confidence TEXT, notion_page_id TEXT,
  PRIMARY KEY (channel, ext_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS seen (channel TEXT NOT NULL, ext_id TEXT NOT NULL, PRIMARY KEY (channel, ext_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS mail_state (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;

-- Notion and Status
CREATE TABLE IF NOT EXISTS notion_pages (
  source TEXT NOT NULL, id INTEGER NOT NULL, page_id TEXT NOT NULL,
  status TEXT NOT NULL,  -- the Status this push last set
  hash TEXT NOT NULL,    -- of the other pushed fields; unchanged -> no request
  PRIMARY KEY (source, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS auto_status (source TEXT NOT NULL, id INTEGER NOT NULL, status TEXT NOT NULL, PRIMARY KEY (source, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS manual_status (source TEXT NOT NULL, id INTEGER NOT NULL, PRIMARY KEY (source, id)) WITHOUT ROWID;

-- Bot chat
CREATE TABLE IF NOT EXISTS chat_messages (
  message_id INTEGER PRIMARY KEY, thread TEXT NOT NULL,
  sent_at INTEGER NOT NULL);  -- epoch ms; 0 = finished, delete now (also what a failed delete is retried by)
CREATE TABLE IF NOT EXISTS bot_state (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS alerts (channel TEXT PRIMARY KEY, failures INTEGER NOT NULL, notified INTEGER NOT NULL, error TEXT) WITHOUT ROWID`;

// Tables created before a column was added get it in place.
function addColumns(db, table, columns) {
  const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  for (const c of columns) if (!have.has(c.split(' ')[0])) db.exec(`ALTER TABLE ${table} ADD COLUMN ${c}`);
}

// Creates and upgrades everything in one write transaction: several processes may start at once.
export function ensureApp(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const stateIsNew = !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'board_state'").get();
    db.exec(APP_TABLES);
    addColumns(db, 'jobs', JOB_COLUMNS);
    addColumns(db, 'live', ['board TEXT']);
    addColumns(db, 'board_state', ['first_pass TEXT', 'last_pass TEXT', 'on_list INTEGER NOT NULL DEFAULT 1', 'last_try TEXT']);
    // Boards already known from `live` must not turn silent again. Only the creator of the table can tell, so the seed lives here.
    if (stateIsNew) db.exec('INSERT OR IGNORE INTO board_state (source, board) SELECT DISTINCT source, board FROM live WHERE board IS NOT NULL');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function open(path, readOnly, ensure) {
  const db = new DatabaseSync(path, { readOnly });
  if (!readOnly) {
    db.exec('PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL'); // timeout first, so the WAL switch can wait too
    ensure(db);
  }
  return db;
}

export const openApp = (path, { readOnly = false } = {}) => open(path, readOnly, ensureApp);
export const openRaw = (path, { readOnly = false } = {}) => open(path, readOnly, (db) => db.exec(RAW_TABLE));
