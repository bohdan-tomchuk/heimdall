import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { JOBS_DDL, JOBS_INSERT, jobValues } from '../store.js';
import { facts, normCompany } from '../facts.js';
import { renderCard } from '../card.js';

const NOW = Date.parse('2026-06-30T00:00:00Z');
const db = () => { const d = new DatabaseSync(':memory:'); d.exec(JOBS_DDL); return d; };
const add = (d, j) => d.prepare(JOBS_INSERT).run(...jobValues({ source: 'djinni', grade: 'senior', company: 'Acme', company_slug: 'acme', title: 'Node Developer', date: '2026-06-01', ...j }));
const get = (d, id) => d.prepare('SELECT * FROM jobs WHERE id = ?').get(id);

test('salary percentile against same-source same-grade Market of 90 days', () => {
  const d = db();
  [1000, 2000, 3000, 4000].forEach((s, i) => add(d, { id: 10 + i, company_slug: `c${i}`, salary_usd_min: s, salary_usd_max: s }));
  add(d, { id: 20, company_slug: 'c5', salary_usd_min: 500, salary_usd_max: 500, grade: 'middle' }); // other grade
  add(d, { id: 21, company_slug: 'c6', salary_usd_min: 9000, salary_usd_max: 9000, source: 'dou' }); // other source
  add(d, { id: 22, company_slug: 'c7', salary_usd_min: 9000, salary_usd_max: 9000, date: '2025-01-01' }); // too old
  add(d, { id: 1, salary_usd_min: 3000, salary_usd_max: 4000 });
  A.equal(facts(get(d, 1), d, { now: NOW }).salaryPercentile, 75);
});

test('missing salary: no percentile; card says «вилку не вказано»', () => {
  const d = db();
  add(d, { id: 1 });
  const f = facts(get(d, 1), d, { now: NOW });
  A.equal(f.salaryPercentile, null);
  A.match(renderCard(get(d, 1), f), /Зарплата: вилку не вказано/);
});

test('publisher Roles per year: reposts within 30 days are one Role', () => {
  const d = db();
  add(d, { id: 1, date: '2026-05-01' });
  add(d, { id: 2, date: '2026-05-20' }); // repost of 1
  add(d, { id: 3, date: '2026-06-25', title: 'Vue Developer' });
  add(d, { id: 4, date: '2025-01-01', title: 'Old' }); // older than a year
  add(d, { id: 5, date: '2026-06-01', company_slug: 'other' });
  const f = facts(get(d, 3), d, { now: NOW });
  A.equal(f.publisherRoles, 2);
  A.equal(f.roleSeenBefore, false);
});

test('Role seen before: same title by the publisher more than 30 days earlier', () => {
  const d = db();
  add(d, { id: 1, date: '2026-03-01' });
  add(d, { id: 2, date: '2026-06-10' });
  A.equal(facts(get(d, 2), d, { now: NOW }).roleSeenBefore, true);
  A.equal(facts(get(d, 1), d, { now: NOW }).roleSeenBefore, false);
});

test('Target / Agency marks come from lists, ignoring case and legal suffixes', () => {
  const d = db();
  add(d, { id: 1, company: 'Acme LLC' });
  const f = facts(get(d, 1), d, { now: NOW, target: new Set([normCompany('ACME')]), agencies: new Set() });
  A.equal(f.isTarget, true);
  A.equal(f.isAgency, false);
  const html = renderCard(get(d, 1), { ...f, isAgency: true });
  A.match(html, /Цільова компанія/);
  A.match(html, /Агенція/);
});

test('card shows all Facts, header, escapes HTML and stays under 4096', () => {
  const d = db();
  add(d, { id: 1, title: '<Node> & co', views: 120, applicants: 7, work_format: 'Віддалено', languages: ['Англійська — B2'], source: 'djinni', url: 'u' });
  const html = renderCard(get(d, 1), facts(get(d, 1), d, { now: NOW }));
  A.match(html, /&lt;Node&gt; &amp; co/);
  A.match(html, /Acme · Djinni/);
  A.match(html, /Віддалено · senior · Англійська — B2/);
  A.match(html, /<b>Факти<\/b>/);
  A.match(html, /Відгуків: 7, переглядів: 120/);
  A.match(html, /Ролей Публікатора за рік: 1/);
  const long = renderCard({ ...get(d, 1), title: '&'.repeat(5000), company: '<'.repeat(5000), url: '>'.repeat(5000) }, facts(get(d, 1), d, { now: NOW }));
  A.ok(long.length <= 4096);
});
