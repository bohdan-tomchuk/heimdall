// Company report: one markdown section per Company board, from app.db (no LLM, no salaries, no comparison between companies).
// Board Vacancies are the jobs with `board` set; the Twin rule is the one the Cards use (facts.onSites).
// Usage: node report.js > BOARDS.md
import { DatabaseSync } from 'node:sqlite';
import { inBoardSegment, accessibleFromUkraine, UKRAINE, REMOTE, FILLER } from './classifier.js';
import { onSites } from './facts.js';
import { JOB_SITES } from './boards.js';

const DAY = 86_400_000;
const day = (iso) => iso.slice(0, 10);
const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : '—');
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const shares = (counts, total) => [...counts].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${pct(n, total)} (${n})`).join(', ');

// Where a Vacancy hires: Ukraine, remote (with the region it names), or an office abroad.
function whereKind(j) {
  const location = (j.location ?? '').trim();
  const parts = location.split(/[;|]/);
  if (parts.some((p) => UKRAINE.test(p))) return 'Україна';
  if (j.work_format === 'Тільки віддалено' || parts.some((p) => REMOTE.test(p))) {
    const region = parts.map((p) => p.trim()).filter((p) => p && p.replace(FILLER, '') !== '');
    return `remote${region.length ? ` (${region.join('; ')})` : ''}`;
  }
  return location ? 'офіси за кордоном' : 'локація не вказана';
}

// boards: the company's board_state rows; first_pass/last_pass are missing on boards seen before they were recorded.
function section(company, jobs, boards, frozen, db) {
  const firsts = boards.map((b) => b.first_pass).filter(Boolean);
  const seenFrom = day((firsts.length ? firsts : jobs.map((j) => j.fetched_at)).sort()[0]);
  const open = jobs.filter((j) => j.closed_at == null);
  const lines = [`## ${company}`, ''];
  if (frozen) {
    const lasts = boards.map((b) => b.last_pass).filter(Boolean);
    const to = day((lasts.length ? lasts : jobs.map((j) => j.closed_at ?? j.fetched_at)).sort().at(-1));
    lines.push(`- Спостерігаємо з ${seenFrom} по ${to} (дошку прибрано зі списку), відкрито на той момент: ${open.length}`);
  } else {
    lines.push(`- Спостерігаємо з ${seenFrom}; відкрито зараз: ${open.length}`);
  }

  const months = new Map();
  for (const j of jobs) {
    if (j.date == null || j.date < seenFrom) continue; // earlier postings are only what was open on the first day
    const month = j.date.slice(0, 7);
    const m = months.get(month) ?? { all: 0, segment: 0, ua: 0 };
    m.all++;
    if (inBoardSegment(j)) m.segment++;
    if (accessibleFromUkraine(j)) m.ua++;
    months.set(month, m);
  }
  lines.push('', `Нові по місяцях (лише Вакансії, що з'явилися після ${seenFrom}):`, '');
  if (months.size) {
    lines.push('| Місяць | Усі | Сегмент | Доступні з України |', '|---|---|---|---|');
    for (const [month, m] of [...months].sort(([a], [b]) => a.localeCompare(b))) lines.push(`| ${month} | ${m.all} | ${m.segment} | ${m.ua} |`);
  } else lines.push('Немає.');

  const where = new Map();
  for (const j of open) { const k = whereKind(j); where.set(k, (where.get(k) ?? 0) + 1); }
  lines.push('', `Де наймає (відкриті): ${open.length ? shares(where, open.length) : 'немає відкритих'}`);

  const spans = jobs.filter((j) => j.date != null && j.date_estimated == null && j.closed_at != null && j.closed_estimated == null)
    .map((j) => (Date.parse(day(j.closed_at)) - Date.parse(j.date)) / DAY);
  lines.push('', `Медіанна Тривалість: ${spans.length ? `${median(spans)} дн. (N=${spans.length}, лише Вакансії з точними обома датами)` : 'немає Вакансій з точними обома датами'}`);

  const dated = jobs.filter((j) => j.date != null);
  const lags = dated.map((j) => onSites(j, db)).filter(Boolean).map((t) => t.lagDays);
  lines.push('', `Охоплення: ${dated.length ? `${pct(lags.length, dated.length)} Вакансій має Двійника на Djinni/DOU (${lags.length} з ${dated.length})` : 'немає Вакансій з датою'}` +
    (lags.length ? `; медіанне запізнення Двійника ${median(lags)} дн.` : ''));
  return lines.join('\n');
}

export function companyReport(db) {
  const jobs = db.prepare('SELECT * FROM jobs WHERE board IS NOT NULL ORDER BY company, date').all().filter((j) => !JOB_SITES.has(j.source));
  const hasState = !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'board_state'").get();
  const state = new Map(hasState ? db.prepare('SELECT * FROM board_state').all().map((r) => [`${r.source}:${r.board}`, r]) : []);
  const byCompany = new Map();
  for (const j of jobs) {
    if (!byCompany.has(j.company)) byCompany.set(j.company, []);
    byCompany.get(j.company).push(j);
  }
  const out = ['# Дошки компаній', '', 'Лише Вакансії дошок; без зарплат і без порівняння компаній між собою. Дані є лише від дня, коли дошку почали збирати.', ''];
  for (const [company, js] of byCompany) {
    const boards = [...new Set(js.map((j) => `${j.source}:${j.board}`))].map((k) => state.get(k)).filter(Boolean);
    const frozen = hasState && !boards.some((b) => b.on_list !== 0);
    out.push(section(company, js, boards, frozen, db), '');
  }
  if (!byCompany.size) out.push('Дошок ще не зібрано.', '');
  return out.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.stdout.write(companyReport(new DatabaseSync(process.env.APP_DB ?? 'app.db', { readOnly: true })));
}
