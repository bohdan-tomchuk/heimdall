// Table shapes shared by fetch.js, parse.js and the live pass (see docs/adr/0001).
export const RAW_DDL = `CREATE TABLE IF NOT EXISTS raw (
  source TEXT NOT NULL,
  id INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,  -- always 1 until live mode re-fetches changed pages
  status INTEGER NOT NULL,   -- 200 job page, 404 no job, 299 200-but-not-a-job-page, other = gave up (retried on next start)
  url TEXT,
  html BLOB,                 -- gzip
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (source, id, revision)
) WITHOUT ROWID`;

export const COLS = ['source', 'id', 'url', 'title', 'company', 'company_slug', 'category', 'category_parent', 'is_active', 'from_archive', 'date', 'date_published',
  'date_updated', 'date_estimated', 'ld_date_posted', 'valid_through', 'salary_raw', 'salary_min', 'salary_max', 'salary_currency',
  'salary_usd_min', 'salary_usd_max', 'salary_level', 'experience_years', 'experience_raw', 'experience_strict', 'work_format',
  'location', 'office', 'languages', 'employment', 'domain', 'company_type', 'test_task', 'badges', 'recruiter_activity', 'views', 'applicants',
  'skills', 'skills_years', 'requirements_found', 'stack_tier', 'backend_hits', 'frontend_hits', 'grade', 'grade_source', 'in_export', 'description', 'fetched_at', 'apply_form', 'apply_url', 'board', 'closed_at', 'closed_estimated', 'checked_at', 'recruiter_name', 'recruiter_url'];
const INT_COLS = new Set(['is_active', 'from_archive', 'requirements_found', 'salary_min', 'salary_max', 'salary_usd_min', 'salary_usd_max', 'salary_level', 'experience_years',
  'experience_strict', 'test_task', 'views', 'applicants', 'in_export', 'closed_estimated']);

export const JOBS_DDL = `CREATE TABLE IF NOT EXISTS jobs (${COLS.map((c) => (INT_COLS.has(c) ? `${c} INTEGER` : c)).join(', ')}, PRIMARY KEY (source, id))`;
export const JOBS_INSERT = `INSERT OR REPLACE INTO jobs VALUES (${COLS.map(() => '?').join(', ')})`;
const toSql = (v) => (v == null ? null : typeof v === 'object' ? JSON.stringify(v) : v);
export const jobValues = (j) => COLS.map((c) => toSql(j[c]));

// jobs tables created before a column was added to COLS get the new columns in place.
export function ensureJobsColumns(db) {
  const have = new Set(db.prepare('PRAGMA table_info(jobs)').all().map((c) => c.name));
  for (const c of COLS) if (!have.has(c)) db.exec(`ALTER TABLE jobs ADD COLUMN ${c}${INT_COLS.has(c) ? ' INTEGER' : ''}`);
}

// Company boards that have been through a pass. on_list = 0: dropped from the Owner's list, its Vacancies frozen.
export const BOARD_STATE_DDL = 'CREATE TABLE IF NOT EXISTS board_state (source TEXT NOT NULL, board TEXT NOT NULL, first_pass TEXT, last_pass TEXT, on_list INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (source, board)) WITHOUT ROWID';

// board_state tables created before first_pass/last_pass/on_list get them in place.
export function ensureBoardState(db) {
  db.exec(BOARD_STATE_DDL);
  const have = new Set(db.prepare('PRAGMA table_info(board_state)').all().map((c) => c.name));
  for (const c of ['first_pass TEXT', 'last_pass TEXT', 'on_list INTEGER NOT NULL DEFAULT 1', 'last_try TEXT']) if (!have.has(c.split(' ')[0])) db.exec(`ALTER TABLE board_state ADD COLUMN ${c}`);
}
