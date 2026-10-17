// Facts for a Card: deterministic figures over app.db, no LLM. The Role rule (publisher + normalized title, per source) mirrors analyze.py.
import { readFileSync } from 'node:fs';
import { findTwin, XWIN } from './twin.js';

const DAY = 86_400_000;
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
const grade = (g) => (g === 'senior' ? 'senior' : 'middle'); // middle/senior counts as middle, as in analytics
export const normTitle = (t) => (t ?? '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
export const normCompany = (s) => {
  const t = (s ?? '').toLowerCase().replace(/\b(llc|inc|ltd|gmbh|corp|corporation|ukraine|україна|tov|тов|group|limited)\b/g, '');
  return t.replace(/[^a-zа-яіїєґ0-9]+/g, '') || t;
};

export function loadList(path) {
  try {
    return new Set(readFileSync(path, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map(normCompany));
  } catch (e) {
    if (e.code === 'ENOENT') return new Set();
    throw e;
  }
}

const mid = (lo, hi) => (lo != null && hi != null ? (lo + hi) / 2 : lo ?? hi ?? null);

// Share (0..100) of same-source, same-grade vacancies of the last 90 days with a lower salary midpoint (USD).
function salaryPercentile(j, db, today) {
  const own = mid(j.salary_usd_min, j.salary_usd_max);
  if (own == null) return null;
  const since = isoDay(today - 90 * DAY);
  const market = db.prepare(`SELECT salary_usd_min lo, salary_usd_max hi, grade FROM jobs
    WHERE source = ? AND date >= ? AND id != ? AND (salary_usd_min IS NOT NULL OR salary_usd_max IS NOT NULL)`)
    .all(j.source, since, j.id).filter((m) => grade(m.grade) === grade(j.grade)).map((m) => mid(m.lo, m.hi));
  if (!market.length) return null;
  return Math.round((100 * market.filter((m) => m < own).length) / market.length);
}

// A board Vacancy's Twin among all Djinni/DOU Vacancies in the date window, whether or not they ever had a Card.
export function onSites(j, db) {
  const t = Date.parse(j.date);
  const lo = isoDay(t - XWIN * DAY), hi = isoDay(t + XWIN * DAY);
  const twin = findTwin(j, db.prepare("SELECT * FROM jobs WHERE source IN ('djinni', 'dou') AND date >= ? AND date <= ?").all(lo, hi));
  return twin ? { source: twin.source, lagDays: Math.round((Date.parse(twin.date) - t) / DAY) } : null;
}

// Roles of the publisher in the last year: same-title vacancies closer than 30 days apart are one Role.
function publisherRoles(j, db, today) {
  const rows = db.prepare('SELECT title, date FROM jobs WHERE source = ? AND company_slug = ? AND date >= ? ORDER BY date')
    .all(j.source, j.company_slug, isoDay(today - 365 * DAY));
  const last = new Map();
  let roles = 0;
  for (const r of rows) {
    const k = normTitle(r.title), t = Date.parse(r.date), prev = last.get(k);
    if (prev === undefined || (t - prev) / DAY > 30) roles++;
    last.set(k, t);
  }
  return roles;
}

// A Role "was opened before" when the publisher had the same title earlier and not just as this Role's own reposts.
function roleSeenBefore(j, db) {
  const t = Date.parse(j.date), title = normTitle(j.title);
  return db.prepare('SELECT title, date FROM jobs WHERE source = ? AND company_slug = ? AND date < ? AND id != ?')
    .all(j.source, j.company_slug, j.date, j.id)
    .some((r) => normTitle(r.title) === title && (t - Date.parse(r.date)) / DAY > 30);
}

export function facts(j, db, { agencies = new Set(), now = Date.now() } = {}) {
  const hasPublisher = j.company_slug != null && j.date != null;
  const roles = {
    publisherRoles: hasPublisher ? publisherRoles(j, db, now) : null,
    roleSeenBefore: hasPublisher ? roleSeenBefore(j, db) : null,
  };
  if (j.board != null) { // company board: a Market percentile would describe the Owner's choice of companies; the publisher is the Employer
    return {
      salaryPercentile: null,
      applicants: null,
      views: null,
      ...roles,
      isAgency: false,
      onSites: j.date != null ? onSites(j, db) : null,
    };
  }
  return {
    salaryPercentile: salaryPercentile(j, db, now),
    applicants: j.applicants ?? null,
    views: j.views ?? null,
    ...roles,
    isAgency: j.company != null && agencies.has(normCompany(j.company)),
  };
}
