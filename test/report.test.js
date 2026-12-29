import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COLS, JOBS_DDL, JOBS_INSERT, jobValues, BOARD_STATE_DDL } from '../src/storage/store.js';
import { companyReport } from '../src/sources/report.js';

const DESC = 'We build a fullstack product with Node.js backend services and React frontend, typescript postgres docker kubernetes aws testing monitoring';
const db = () => {
  const d = new DatabaseSync(':memory:');
  d.exec(JOBS_DDL);
  d.exec(BOARD_STATE_DDL);
  return d;
};
const add = (d, j) => d.prepare(JOBS_INSERT).run(...jobValues({
  source: 'lever', board: 'acme', company: 'Acme', company_slug: 'acme', title: 'Fullstack Node React Developer', grade: 'senior', stack_tier: 'high',
  location: 'Remote', description: DESC, fetched_at: '2026-10-01T06:00:00.000Z', date: '2026-10-01', ...j,
}));

test('report: observing from, open now, Duration only from exact dates, new per month', () => {
  const d = db();
  d.prepare("INSERT INTO board_state (source, board) VALUES ('lever', 'acme')").run();
  add(d, { id: 1, date: '2026-09-01' }); // posted before observation: open on day one
  add(d, { id: 2, date: '2026-10-03', fetched_at: '2026-10-03T06:00:00.000Z', closed_at: '2026-10-13T06:00:00.000Z', title: 'Python Developer', stack_tier: null });
  add(d, { id: 3, date: '2026-10-05', fetched_at: '2026-10-05T06:00:00.000Z', closed_at: '2026-10-11T06:00:00.000Z', title: 'Other' });
  add(d, { id: 4, date: '2026-10-02', date_estimated: 1, closed_at: '2026-10-20T06:00:00.000Z' }); // estimated date: no Duration
  const r = companyReport(d);
  A.match(r, /Спостерігаємо з 2026-10-01; відкрито зараз: 1/);
  A.match(r, /Медіанна Тривалість: 8 дн\. \(N=2/);
  A.match(r, /\| 2026-10 \| 3 \| 2 \| 3 \|/);
  A.match(r, /remote 100% \(1\)/);
});

test('report: Coverage and Twin lag over Djinni/DOU vacancies', () => {
  const d = db();
  d.prepare("INSERT INTO board_state (source, board) VALUES ('lever', 'acme')").run();
  add(d, { id: 1, date: '2026-10-01' });
  add(d, { id: 2, date: '2026-10-01', title: 'Unrelated Designer', description: 'pixel art illustration branding kerning typography posters' });
  add(d, { id: 3, date: '2026-10-01', title: 'Backend Go Dev', description: 'golang kubernetes services grpc protobuf' });
  add(d, { id: 100, source: 'djinni', board: null, company_slug: 'acme-d', date: '2026-10-10' });
  const r = companyReport(d);
  A.match(r, /Охоплення: 33% Вакансій має Двійника на Djinni\/DOU \(1 з 3\); медіанне запізнення Двійника 9 дн\./);
  A.ok(!/## Djinni|acme-d/.test(r));
});

test('report: frozen board and Ukraine/abroad split', () => {
  const d = db();
  add(d, { id: 1, location: 'Kyiv, Ukraine' });
  add(d, { id: 2, location: 'Berlin, Germany' });
  const r = companyReport(d);
  A.match(r, /по 2026-10-01 \(дошку прибрано зі списку\)/);
  A.match(r, /Україна 50% \(1\), офіси за кордоном 50% \(1\)|офіси за кордоном 50% \(1\), Україна 50% \(1\)/);
});

test('report: observed from the first pass and to the last pass of the board, not from Revision dates', () => {
  const d = db();
  d.prepare("INSERT INTO board_state VALUES ('lever', 'acme', '2026-01-05T06:00:00.000Z', '2026-03-20T06:00:00.000Z', 0)").run();
  add(d, { id: 1, fetched_at: '2026-02-10T06:00:00.000Z' }); // revised after the first pass
  A.match(companyReport(d), /з 2026-01-05 по 2026-03-20 \(дошку прибрано зі списку\)/);
});

test('report: estimated closing dates stay out of Duration', () => {
  const d = db();
  d.prepare("INSERT INTO board_state (source, board) VALUES ('lever', 'acme')").run();
  add(d, { id: 1, date: '2026-10-01', closed_at: '2026-10-11T06:00:00.000Z' });
  add(d, { id: 2, date: '2026-10-01', closed_at: '2026-10-03T06:00:00.000Z', closed_estimated: 1 });
  A.match(companyReport(d), /Медіанна Тривалість: 10 дн\. \(N=1,/);
});

test('market analytics skip board vacancies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'an-'));
  const row = (id, board) => JSON.stringify({ ...Object.fromEntries(COLS.map((c) => [c, null])), source: 'djinni', id, board, title: 'Fullstack Node', company: `C${id}`, company_slug: `c${id}`, date: '2026-09-01', grade: 'senior', description: '', skills: '[]' });
  writeFileSync(join(dir, 'a.jsonl'), `${row(1, null)}\n${row(2, 'acme')}\n`);
  const out = execFileSync('python3', ['-I', 'history/analyze.py', join(dir, 'a.jsonl')], { encoding: 'utf8' });
  A.ok(!out.includes('C2'));
  A.match(out, /Сирих вакансій: \*\*1\*\*/);
});

test('report: job-site Vacancies are not companies', () => {
  const d = db();
  add(d, { id: 1 });
  add(d, { id: 2, source: 'wwr', board: 'full-stack-programming', company: 'Toptal', title: 'Fullstack Node React Developer' });
  const r = companyReport(d);
  A.match(r, /Acme/);
  A.ok(!/Toptal/.test(r));
});
