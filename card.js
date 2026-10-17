// Vacancy Card text for Telegram (HTML parse mode). Minimal: title, publisher, salary, apply form, link.
import { salaryFor } from './profile.js';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ' ');

// Free-text fields are capped so the whole Card stays under Telegram's 4096 limit without cutting inside an entity or tag.
const cap = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function salaryText(j) {
  const { salary_min: lo, salary_max: hi, salary_currency: cur } = j;
  if (lo == null && hi == null) return 'вилку не вказано';
  if (lo == null) return `до ${cur}${fmt(hi)}`;
  if (hi == null) return `від ${cur}${fmt(lo)}`;
  return lo === hi ? `${cur}${fmt(lo)}` : `${cur}${fmt(lo)}–${fmt(hi)}`;
}

export function formText(j) {
  const cv = 'не забудь прикріпити CV';
  switch (j.apply_form) {
    case 'djinni': return `Форма: Djinni — ${cv}`;
    case 'dou_internal': return `Форма: DOU — ${cv}`;
    case 'external': return `Форма: зовнішня — ${cv}\n${cap(j.apply_url ?? '', 250)}`;
    default: return 'Форми немає — вакансія закрита';
  }
}

const SOURCES = { djinni: 'Djinni', dou: 'DOU', greenhouse: 'Greenhouse', lever: 'Lever', recruitee: 'Recruitee', smartrecruiters: 'SmartRecruiters', workday: 'Workday' };

function english(j) {
  let langs = j.languages;
  if (typeof langs === 'string') { try { langs = JSON.parse(langs); } catch { langs = [langs]; } }
  return (langs ?? []).find((l) => /англ|english/i.test(l)) ?? null;
}

function onSitesLine(twin) {
  if (!twin) return 'на Djinni: ще немає';
  const sign = twin.lagDays >= 0 ? '+' : '';
  return `на ${SOURCES[twin.source]}: так (${sign}${twin.lagDays} дн.)`;
}

function factLines(j, f) {
  const percentile = f.salaryPercentile != null ? ` (вище, ніж у ${f.salaryPercentile}% Ринку за 90 днів)` : '';
  const salary = j.board != null ? (j.salary_raw ?? 'вилку не вказано') : salaryText(j);
  const lines = [`Зарплата: ${salary}${percentile}`];
  if (f.applicants != null || f.views != null) lines.push(`Відгуків: ${f.applicants ?? '—'}, переглядів: ${f.views ?? '—'}`);
  if (f.publisherRoles != null) lines.push(`Ролей Публікатора за рік: ${f.publisherRoles}${f.roleSeenBefore ? ', ця Роль уже відкривалася' : ''}`);
  if (f.onSites !== undefined) lines.push(onSitesLine(f.onSites));
  return lines;
}

const REAL_MODEL = { product: 'продукт', outsource: 'аутсорс', outstaff: 'аутстаф', agency: 'агенція', unclear: 'неясно' };
const WORK_TYPE = { greenfield: 'з нуля', maintenance: 'підтримка', migration: 'міграція', firefighting: 'гасіння пожеж', scaling: 'масштабування' };
const SCOPE = { under: 'менший за грейд', match: 'відповідає грейду', over: 'більший за грейд' };
const MISSING = { tests: 'тести', ci: 'CI', code_review: 'code review', team_size: 'розмір команди', manager: 'менеджер', process: 'процес', oncall: 'on-call' };
const FIELD_LABEL = { real_model: 'Модель', work_type: 'Тип роботи', scope_vs_grade: 'Scope', exp_inflation: 'Інфляція досвіду', chaos_markers: 'Ознаки хаосу' };

// LLM interpretation, kept visually apart from Facts; quotes are expandable so the Card reads in 5 seconds.
function assessmentLines(a) {
  const yn = (b) => (b ? 'так' : 'ні');
  const lines = [
    `Модель: ${REAL_MODEL[a.real_model]}`,
    `Тип роботи: ${a.work_type.map((w) => WORK_TYPE[w]).join(', ') || '—'}`,
    `Scope: ${SCOPE[a.scope_vs_grade]}`,
    `Інфляція досвіду: ${yn(a.exp_inflation)}`,
    `Ознаки хаосу: ${yn(a.chaos_markers)}`,
    `Не вистачає в тексті: ${a.missing.map((m) => MISSING[m]).join(', ') || '—'}`,
  ].map(esc);
  // A quote under a negative flag ("Інфляція досвіду: ні") reads as evidence for the opposite, so flags are quoted only when raised.
  const quotes = Object.entries(a.evidence).filter(([k]) => FIELD_LABEL[k] && !((k === 'exp_inflation' || k === 'chaos_markers') && !a[k]))
    .map(([k, q]) => `${esc(FIELD_LABEL[k])}: «${esc(cap(q, 200))}»`);
  return quotes.length ? [...lines, `<blockquote expandable>${quotes.join('\n')}</blockquote>`] : lines;
}

export function renderCard(j, f, twins = [], assessments = null) {
  const head = [j.work_format, j.grade, english(j)].filter(Boolean).join(' · ');
  const marks = f ? [f.isAgency && '🏢 Агенція'].filter(Boolean) : [];
  const sourceName = SOURCES[j.source] ?? j.source;
  const lines = [
    `<b>${esc(cap(j.title, 150))}</b>`,
    esc([cap(j.company ?? 'Публікатор невідомий', 80), sourceName].filter(Boolean).join(' · ')),
    head && esc(head),
    ...marks,
    f ? `\n<b>Факти</b>\n${factLines(j, f).map(esc).join('\n')}` : esc(salaryText(j)),
    assessments && `\n<b>Оцінки (LLM)</b>\n${assessmentLines(assessments).join('\n')}`,
    `\n${esc(formText(j))}`,
    esc(cap(j.url ?? '', 250)),
    ...twins.map((t) => `\n${esc(`також на ${SOURCES[t.source] ?? t.source}`)}: ${esc(cap(t.url ?? '', 250))}\n${esc(formText(t))}`),
  ].filter(Boolean);
  return lines.join('\n');
}

// The Draft goes as its own message, so one tap on the <pre> block copies exactly the text to paste.
export const renderDraft = (draft) => `<b>Чернетка відгуку</b>\n<pre>${esc(draft)}</pre>`;

// External apply forms: everything to paste into ATS fields in one message. Fixed fields come from the Profile verbatim.
export function renderPackage(j, result, profile) {
  const field = (label, value) => `<b>${esc(label)}</b>\n<pre>${esc(value)}</pre>`;
  return [
    `<b>Пакет подачі</b>\n${esc(cap(j.title, 150))}`,
    field('Чернетка', result.draft),
    field('Intro', result.answers.intro),
    field('Чому ми', result.answers.why_us),
    field('Очікувана зарплата', salaryFor(profile, j.grade)),
    field('Notice period', profile.notice_period),
    field('Англійська', profile.english),
    field('Локація', profile.location),
    profile.status && field('Статус', profile.status),
    field('Формат', profile.format),
    field('Посилання', profile.links.join('\n')),
  ].filter(Boolean).join('\n\n');
}

// Buttons under a Card (🔁 regenerate, ✅ applied, 🙈 not interested); callback_data carries the Vacancy key.
export const cardMarkup = (source, id) => ({ reply_markup: { inline_keyboard: [[
  { text: '🔁', callback_data: `rd:${source}:${id}` },
  { text: '✅ Подав', callback_data: `ap:${source}:${id}` },
  { text: '🙈 Не цікаво', callback_data: `ni:${source}:${id}` },
]] } });

export const reasonMarkup = (source, id, reasons) => ({ reply_markup: { inline_keyboard: [
  Object.entries(reasons).map(([k, label]) => ({ text: label, callback_data: `nr:${source}:${id}:${k}` })),
] } });
