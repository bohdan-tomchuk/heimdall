// Stage 2: raw HTML (<source>.db:raw) -> jobs table + fullstack.<source>.csv + fullstack.<source>.jsonl.
// Page -> fields is drivers/<SOURCE>.js; classification and export are shared, so both sources use the same criteria.
// Safe to re-run any time: rebuilds `jobs` from scratch.
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import * as cheerio from 'cheerio';

const SOURCE = process.env.SOURCE ?? 'djinni';
const drv = await import(`./drivers/${SOURCE}.js`);
const DB = process.env.DB ?? `${SOURCE}.db`;
const OUT = process.env.OUT ?? '.';
const FROM_DATE = process.env.FROM_DATE ?? '2024-01-01';

// ---------- stack / grade classification ----------
const canon = (m) => m.toLowerCase().replace(/[.\s]?js$/, '');
const NOT_RN = '(?![\\s-]*native)'; // React Native is mobile, not web front
// Title + skills: companies chose these words, case-insensitive is fine.
const BACK_TS = /\b(node(?:\.?js)?|nest(?:\.?js)?|express(?:\.?js)?|fastify|koa(?:\.?js)?|hapi(?:\.?js)?|adonis(?:\.?js)?|trpc)\b/gi;
const FRONT_TS = new RegExp(`\\b(react(?:\\.?js)?${NOT_RN}|next\\.?js|vue(?:\\.?js)?|nuxt(?:\\.?js)?|angular(?:js)?)\\b`, 'gi');
// Description: unambiguous tokens in any case ("nodejs", "NUXT.JS", "vue"), ambiguous words only capitalized
// to dodge "react to incidents", "express interest", "next steps".
const BACK_DESC = [BACK_TS, /\b(Node|NestJS|Nest|Express)\b/g];
const FRONT_DESC = [new RegExp(`\\b(react\\.?js|next\\.?js|vue(?:\\.?js)?|nuxt(?:\\.?js)?|angular(?:js)?)\\b`, 'gi'), new RegExp(`\\b(React)\\b${NOT_RN}`, 'g')];
const OTHER_BACK = /(^|[\s,(/])(php|laravel|symfony|python|django|fastapi|flask|java|spring|\.net|c#|ruby|rails|golang|go|elixir|scala|kotlin)(?=$|[\s,)/.])/i;
const JS_CAT = /^(fullstack|node|javascript|react|vue|angular|front)/i;
const hits = (res, s) => [...new Set([res].flat().flatMap((re) => [...s.matchAll(re)].map((m) => canon(m[1]))))];

function classify(j) {
  const ts = `${j.title} , ${j.skills.join(' , ')}`;
  const backTs = hits(BACK_TS, ts), frontTs = hits(FRONT_TS, ts);
  const backAll = [...new Set([...backTs, ...hits(BACK_DESC, j.description)])];
  const frontAll = [...new Set([...frontTs, ...hits(FRONT_DESC, j.description)])];
  const fullTitle = /full[\s-]?stack/i.test(j.title);
  const cats = [...(j.category ?? '').split(/,\s*/), j.category_parent ?? ''];
  const fullCat = cats.includes('Fullstack');
  const jsCat = cats.some((c) => JS_CAT.test(c));
  // "Backend Node.js Developer" + React in skills, "Frontend Engineer" + Node in skills: one-sided title.
  const titleBack = hits(BACK_TS, j.title).length > 0 || /back[\s-]?end/i.test(j.title);
  const titleFront = hits(FRONT_TS, j.title).length > 0 || /front[\s-]?end/i.test(j.title);

  let tier = null;
  if (backAll.length && frontAll.length && (jsCat || fullTitle)) {
    if (fullCat || fullTitle) tier = 'high';
    else if (backTs.length && frontTs.length && titleBack === titleFront) tier = 'medium';
    else tier = 'low';
    // "Fullstack (Laravel + React)" with Node only in the description is not a Node job.
    if (tier !== 'low' && !backTs.length && OTHER_BACK.test(ts)) tier = 'low';
  }

  const t = j.title;
  let grade, grade_source = 'title';
  if (/\b(lead|leader|team\s*lead|tech\s*lead|teamlead|techlead|head|architect|principal|staff|cto|manager)\b|тімлід|техлід|керівник/i.test(t)) grade = 'lead+';
  else if (/\b(senior|sr)\b/i.test(t)) grade = /\b(middle|mid)\b/i.test(t) ? 'middle/senior' : 'senior';
  else if (/\b(middle|mid)\b/i.test(t)) grade = 'middle';
  else if (/\b(junior|jr|trainee|intern)\b/i.test(t)) grade = 'junior';
  else {
    grade_source = 'experience';
    const y = j.experience_years;
    grade = y == null ? 'unknown' : y < 2 ? 'junior' : y < 5 ? 'middle' : 'senior';
  }
  return { stack_tier: tier, backend_hits: backAll, frontend_hits: frontAll, grade, grade_source };
}

if (process.env.SELFTEST) {
  const { strict: A } = await import('node:assert');
  const { parseSalary, uaDate, UA_DATE } = await import('./lib.js');
  const dou = await import('./drivers/dou.js');
  A.deepEqual(parseSalary('до $2000'), { min: null, max: 2000, cur: '$' });
  A.deepEqual(parseSalary('$1500-2000'), { min: 1500, max: 2000, cur: '$' });
  A.deepEqual(parseSalary('$1000–3000'), { min: 1000, max: 3000, cur: '$' });
  A.deepEqual(parseSalary('40 000–60 000 грн'), { min: 40000, max: 60000, cur: '₴' });
  A.equal(uaDate(['', '17', 'грудня', undefined], '2026-01-05T00:00:00Z'), '2025-12-17');
  A.equal(uaDate('Опубліковано 1 вересня 1001 перегляд'.match(UA_DATE), '2026-09-30T00:00:00Z'), '2026-09-01');
  A.equal(uaDate('Опубліковано 1 вересня 2025'.match(UA_DATE), '2026-09-30T00:00:00Z'), '2025-09-01');
  const desc = ['About the project', 'We build things for the team.', 'Requirements:', '- 5+ years of experience', '- Node.js, React',
    'Core Technical Skills', '— TypeScript', 'Nice to have:', '- Python', 'What we offer', '- Money'].join('\n');
  A.deepEqual(dou.requirements(desc), ['5+ years of experience', 'Node.js, React', 'TypeScript']);
  A.equal(dou.requirements('Responsibilities\n- code'), null);
  A.deepEqual(dou.requirements('Що для нас важливо\n- 3+ роки з Node.js\nБуде плюсом\n- Vue'), ['3+ роки з Node.js']);
  A.equal(dou.experienceYears('5+ years in software, 2+ years with React').years, 5);
  A.equal(dou.experienceYears('від 2-3 років досвіду').years, 2);
  const base = { category: 'Fullstack', category_parent: null, skills: [], description: '', experience_years: 3 };
  const c = (o) => classify({ ...base, ...o });
  A.equal(c({ title: 'Senior Full Stack Developer (Node.js, React)' }).stack_tier, 'high');
  A.equal(c({ title: 'Senior Full Stack Developer (Node.js, React)' }).grade, 'senior');
  A.equal(c({ title: 'Full Stack Developer (Laravel, React)', description: 'Node is a plus' }).stack_tier, 'low');
  A.equal(c({ category: 'React.js', title: 'Frontend Developer', skills: ['React.js'], description: 'basic Node.js' }).stack_tier, 'low');
  A.equal(c({ category: 'Node.js', title: 'Middle Node.js Developer', skills: ['Node.js', 'React'] }).stack_tier, 'low'); // one-sided title
  A.equal(c({ title: 'Fullstack Developer', description: 'react to incidents, next steps, express interest' }).stack_tier, null);
  A.equal(c({ title: 'Tech Lead Fullstack (Node/React)' }).grade, 'lead+');
  A.equal(c({ title: 'Strong Middle/Senior Fullstack' }).grade, 'middle/senior');
  A.equal(c({ title: 'Fullstack Developer', experience_years: 5 }).grade, 'senior');
  A.equal(c({ title: 'Team Leader - Full stack Developer' }).grade, 'lead+');
  A.equal(c({ category: 'Node.js, Fullstack', title: 'Middle Node.js Developer', description: 'nodejs, vue, vuex, react' }).stack_tier, 'high');
  A.equal(c({ category: 'Node.js', title: 'Backend Nodejs Developer', skills: ['Node.js', 'Next.js'] }).stack_tier, 'low');
  A.equal(c({ category: 'JavaScript / Front-End', title: 'Frontend Engineer', skills: ['React.js', 'Node.js'] }).stack_tier, 'low');
  A.equal(c({ category: 'Node.js', title: 'Middle React+Node developer', skills: ['React.js', 'Node.js'] }).stack_tier, 'medium');
  A.deepEqual(c({ title: 'Fullstack', skills: ['React Native', 'Node.js'] }).frontend_hits, []);
  A.deepEqual(c({ title: 'Fullstack', description: 'nodejs, NUXT.JS/VUE' }).frontend_hits, ['nuxt', 'vue']);
  console.log('selftest ok');
  process.exit(0);
}

// ---------- run ----------
const db = new DatabaseSync(DB);
const COLS = ['source', 'id', 'url', 'title', 'company', 'company_slug', 'category', 'category_parent', 'is_active', 'from_archive', 'date', 'date_published',
  'date_updated', 'date_estimated', 'ld_date_posted', 'valid_through', 'salary_raw', 'salary_min', 'salary_max', 'salary_currency',
  'salary_usd_min', 'salary_usd_max', 'salary_level', 'experience_years', 'experience_raw', 'experience_strict', 'work_format',
  'location', 'office', 'languages', 'employment', 'domain', 'company_type', 'test_task', 'badges', 'recruiter_activity', 'views', 'applicants',
  'skills', 'skills_years', 'requirements_found', 'stack_tier', 'backend_hits', 'frontend_hits', 'grade', 'grade_source', 'in_export', 'description', 'fetched_at'];
const INT_COLS = new Set(['is_active', 'from_archive', 'requirements_found', 'salary_min', 'salary_max', 'salary_usd_min', 'salary_usd_max', 'salary_level', 'experience_years',
  'experience_strict', 'test_task', 'views', 'applicants', 'in_export']);
console.log(`${SOURCE}: ${drv.prepare(db) ?? 'ready'}`);
db.exec(`DROP TABLE IF EXISTS jobs; CREATE TABLE jobs (${COLS.map((c) => (c === 'id' ? 'id INTEGER PRIMARY KEY' : INT_COLS.has(c) ? `${c} INTEGER` : c)).join(', ')})`);
const ins = db.prepare(`INSERT INTO jobs VALUES (${COLS.map(() => '?').join(', ')})`);
const toSql = (v) => (v == null ? null : typeof v === 'object' ? JSON.stringify(v) : v);

const EXPORT_GRADES = new Set(['middle', 'middle/senior', 'senior']);
const exported = [];
let n = 0, failed = 0;
db.exec('BEGIN');
for (const r of db.prepare('SELECT id, url, html, fetched_at FROM raw WHERE status = 200').iterate()) {
  let j;
  try {
    const html = gunzipSync(r.html).toString('utf8');
    j = drv.parseJob({ id: r.id, url: r.url, html, fetchedAt: r.fetched_at, $: cheerio.load(html) });
  } catch (e) {
    failed++; console.error(`parse fail ${r.id}: ${e.message}`); continue;
  }
  Object.assign(j, classify(j), { source: SOURCE, fetched_at: r.fetched_at });
  j.in_export = +(['high', 'medium'].includes(j.stack_tier) && EXPORT_GRADES.has(j.grade) && (j.date ?? '9') >= FROM_DATE);
  ins.run(...COLS.map((c) => toSql(j[c])));
  if (j.in_export) exported.push(Object.fromEntries(COLS.map((c) => [c, j[c] ?? null]))); // same keys for every source
  if (++n % 10000 === 0) console.log(`parsed ${n}`);
}
db.exec('COMMIT');

exported.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.id - b.id);
writeFileSync(`${OUT}/fullstack.${SOURCE}.jsonl`, exported.map((j) => JSON.stringify(j)).join('\n') + '\n');
const csvCell = (v) => { const s = v == null ? '' : Array.isArray(v) ? v.join('; ') : typeof v === 'object' ? JSON.stringify(v) : String(v); return `"${s.replace(/"/g, '""')}"`; };
writeFileSync(`${OUT}/fullstack.${SOURCE}.csv`, '﻿' + [COLS.join(','), ...exported.map((j) => COLS.map((c) => csvCell(j[c])).join(','))].join('\n') + '\n');

const q = (sql) => db.prepare(sql).all();
console.log(`\nparsed ${n}, failed ${failed}, exported ${exported.length} (tier high|medium, grade middle..senior, date >= ${FROM_DATE})`);
console.table(q(`SELECT stack_tier, grade, count(*) n FROM jobs WHERE stack_tier IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 3 DESC`));
console.table(q(`SELECT category, count(*) n FROM jobs GROUP BY 1 ORDER BY 2 DESC LIMIT 25`));
if (SOURCE === 'dou') {
  console.table(q(`SELECT from_archive, count(*) n, round(avg(requirements_found) * 100) AS req_found_pct FROM jobs GROUP BY 1`));
  console.table(q(`SELECT stack_tier, count(*) n, round(avg(requirements_found) * 100) AS req_found_pct FROM jobs
    WHERE category IN ('Node.js', 'Front End') GROUP BY 1`));
}
