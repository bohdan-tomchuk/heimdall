// Stage 2: raw HTML (raw.db) -> app.db:jobs + fullstack.<source>.csv + fullstack.<source>.jsonl.
// Page -> fields is drivers/<SOURCE>.js; classification and export are shared, so both sources use the same criteria.
// Safe to re-run any time: rebuilds this source's rows in `jobs` from scratch.
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import * as cheerio from 'cheerio';
import { classify, inSegment } from './classifier.js';

const SOURCE = process.env.SOURCE ?? 'djinni';
const drv = await import(`./drivers/${SOURCE}.js`);
const RAW_DB = process.env.RAW_DB ?? 'raw.db';
const APP_DB = process.env.APP_DB ?? 'app.db';
const OUT = process.env.OUT ?? '.';
const FROM_DATE = process.env.FROM_DATE ?? '2024-01-01';

// ---------- run ----------
const raw = new DatabaseSync(RAW_DB, { readOnly: true });
const db = new DatabaseSync(APP_DB);
// Latest revision of each page we managed to fetch.
const RAW_ROWS = `SELECT id, url, html, fetched_at FROM raw r WHERE source = ? AND status = 200
  AND revision = (SELECT max(revision) FROM raw WHERE source = r.source AND id = r.id AND status = 200)`;
const COLS = ['source', 'id', 'url', 'title', 'company', 'company_slug', 'category', 'category_parent', 'is_active', 'from_archive', 'date', 'date_published',
  'date_updated', 'date_estimated', 'ld_date_posted', 'valid_through', 'salary_raw', 'salary_min', 'salary_max', 'salary_currency',
  'salary_usd_min', 'salary_usd_max', 'salary_level', 'experience_years', 'experience_raw', 'experience_strict', 'work_format',
  'location', 'office', 'languages', 'employment', 'domain', 'company_type', 'test_task', 'badges', 'recruiter_activity', 'views', 'applicants',
  'skills', 'skills_years', 'requirements_found', 'stack_tier', 'backend_hits', 'frontend_hits', 'grade', 'grade_source', 'in_export', 'description', 'fetched_at'];
const INT_COLS = new Set(['is_active', 'from_archive', 'requirements_found', 'salary_min', 'salary_max', 'salary_usd_min', 'salary_usd_max', 'salary_level', 'experience_years',
  'experience_strict', 'test_task', 'views', 'applicants', 'in_export']);
console.log(`${SOURCE}: ${drv.prepare(raw.prepare(RAW_ROWS).iterate(SOURCE)) ?? 'ready'}`);
db.exec(`CREATE TABLE IF NOT EXISTS jobs (${COLS.map((c) => (INT_COLS.has(c) ? `${c} INTEGER` : c)).join(', ')}, PRIMARY KEY (source, id))`);
db.prepare('DELETE FROM jobs WHERE source = ?').run(SOURCE);
const ins = db.prepare(`INSERT INTO jobs VALUES (${COLS.map(() => '?').join(', ')})`);
const toSql = (v) => (v == null ? null : typeof v === 'object' ? JSON.stringify(v) : v);

const exported = [];
let n = 0, failed = 0;
db.exec('BEGIN');
for (const r of raw.prepare(RAW_ROWS).iterate(SOURCE)) {
  let j;
  try {
    const html = gunzipSync(r.html).toString('utf8');
    j = drv.parseJob({ id: r.id, url: r.url, html, fetchedAt: r.fetched_at, $: cheerio.load(html) });
  } catch (e) {
    failed++; console.error(`parse fail ${r.id}: ${e.message}`); continue;
  }
  Object.assign(j, classify(j), { source: SOURCE, fetched_at: r.fetched_at });
  j.in_export = +(inSegment(j) && (j.date ?? '9') >= FROM_DATE);
  ins.run(...COLS.map((c) => toSql(j[c])));
  if (j.in_export) exported.push(Object.fromEntries(COLS.map((c) => [c, j[c] ?? null]))); // same keys for every source
  if (++n % 10000 === 0) console.log(`parsed ${n}`);
}
db.exec('COMMIT');

exported.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.id - b.id);
writeFileSync(`${OUT}/fullstack.${SOURCE}.jsonl`, exported.map((j) => JSON.stringify(j)).join('\n') + '\n');
const csvCell = (v) => { const s = v == null ? '' : Array.isArray(v) ? v.join('; ') : typeof v === 'object' ? JSON.stringify(v) : String(v); return `"${s.replace(/"/g, '""')}"`; };
writeFileSync(`${OUT}/fullstack.${SOURCE}.csv`, '﻿' + [COLS.join(','), ...exported.map((j) => COLS.map((c) => csvCell(j[c])).join(','))].join('\n') + '\n');

const q = (sql) => db.prepare(sql).all(SOURCE);
console.log(`\nparsed ${n}, failed ${failed}, exported ${exported.length} (tier high|medium, grade middle..senior, date >= ${FROM_DATE})`);
console.table(q(`SELECT stack_tier, grade, count(*) n FROM jobs WHERE source = ? AND stack_tier IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 3 DESC`));
console.table(q(`SELECT category, count(*) n FROM jobs WHERE source = ? GROUP BY 1 ORDER BY 2 DESC LIMIT 25`));
if (SOURCE === 'dou') {
  console.table(q(`SELECT from_archive, count(*) n, round(avg(requirements_found) * 100) AS req_found_pct FROM jobs WHERE source = ? GROUP BY 1`));
  console.table(q(`SELECT stack_tier, count(*) n, round(avg(requirements_found) * 100) AS req_found_pct FROM jobs
    WHERE source = ? AND category IN ('Node.js', 'Front End') GROUP BY 1`));
}
