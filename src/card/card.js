import { facts } from '../vacancy/facts.js';
import { latestDraft } from '../applications/applications.js';

// Vacancy Card text for Telegram (HTML parse mode): title, publisher, Facts, Assessments, apply form, labelled links, Draft.
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// A link labelled with where it leads; the URL sits in href only, so it never eats the Card's visible length.
const link = (url, label) => (url ? `<a href="${esc(url).replace(/"/g, '&quot;')}">${esc(label)}</a>` : null);
// Telegram's 4096 limit counts the text after parsing: no tags, an entity is one character.
export const visibleLength = (html) => html.replace(/<[^>]*>/g, '').replace(/&\w+;/g, '&').length;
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
    case 'linkedin': return 'Форма: LinkedIn — увійди в акаунт, не забудь CV';
    case 'external': return `Форма: зовнішня — ${cv}`;
    default: return 'Форми немає — вакансія закрита';
  }
}

const SOURCES = { djinni: 'Djinni', dou: 'DOU', ashby: 'Ashby', bamboohr: 'BambooHR', breezy: 'Breezy', greenhouse: 'Greenhouse', lever: 'Lever', oracle: 'Oracle Recruiting', peopleforce: 'PeopleForce', recruitee: 'Recruitee', teamtailor: 'Teamtailor', smartrecruiters: 'SmartRecruiters', workable: 'Workable', workday: 'Workday', wwr: 'We Work Remotely', remotive: 'Remotive', nofluffjobs: 'No Fluff Jobs', jobgether: 'Jobgether', wellfound: 'Wellfound', linkedin: 'LinkedIn', himalayas: 'Himalayas' };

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
function assessmentLines(a, withQuotes = true) {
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
  return withQuotes && quotes.length ? [...lines, `<blockquote expandable>${quotes.join('\n')}</blockquote>`] : lines;
}

// Links of one Vacancy: its page on the Source, external apply form, and direct recruiter if known from the posting page.
const linkLines = (j) => [
  link(j.url, `Вакансія на ${SOURCES[j.source] ?? j.source ?? 'Джерелі'}`),
  j.apply_form === 'external' && link(j.apply_url, 'Зовнішня форма подачі'),
  j.recruiter_url
    ? link(j.recruiter_url, j.recruiter_name ? `Рекрутер: ${j.recruiter_name}` : 'Рекрутер на LinkedIn')
    : (j.recruiter_name ? `Рекрутер: ${esc(j.recruiter_name)}` : null),
].filter(Boolean);

// The Draft sits at the end of the Card in a <pre> block, so one tap copies exactly the text to paste.
export function renderCard(j, f, twins = [], assessments = null) {
  const head = [j.work_format, j.grade, english(j)].filter(Boolean).join(' · ');
  const marks = f ? [f.isAgency && '🏢 Агенція'].filter(Boolean) : [];
  const sourceName = SOURCES[j.source] ?? j.source;
  const render = (quotes) => [
    `<b>${esc(cap(j.title, 150))}</b>`,
    esc([cap(j.company ?? 'Публікатор невідомий', 80), sourceName].filter(Boolean).join(' · ')),
    head && esc(head),
    ...marks,
    f ? `\n<b>Факти</b>\n${factLines(j, f).map(esc).join('\n')}` : esc(salaryText(j)),
    assessments && `\n<b>Оцінки (LLM)</b>\n${assessmentLines(assessments, quotes).join('\n')}`,
    `\n${esc(formText(j))}`,
    ...linkLines(j),
    ...twins.flatMap((t) => [`\n${esc(`також на ${SOURCES[t.source] ?? t.source}`)}`, esc(formText(t)), ...linkLines(t)]),
    assessments?.draft && `\n${renderDraft(assessments.draft)}`,
  ].filter(Boolean).join('\n');
  // Dropping the quotes is enough for a Draft up to 1200 chars.
  const card = render(true);
  return visibleLength(card) > 4096 ? render(false) : card;
}

export const renderDraft = (draft) => `<b>Чернетка відгуку</b>\n<pre>${esc(draft)}</pre>`;

// Buttons under a Card (🔁 regenerate, ✅ applied, ⏭ skip, 🔍 find recruiter); callback_data carries the Vacancy key.
// ✅ / ⏭ keep a mark once pressed, for as long as the Card stays in the chat; ⏳ replaces 🔁 while a Draft is being generated or 🔍 while searching for recruiters.
// Telegram caps callback_data at 64 bytes; a longer key is sent as `kind:#` and the bot finds the Card by the pressed message.
const cb = (kind, source, id) => { const d = `${kind}:${source}:${id}`; return Buffer.byteLength(d) > 64 ? `${kind}:#` : d; };
export const cardMarkup = (source, id, { applied, dismissed, busy, findingRecruiter } = {}) => ({ reply_markup: { inline_keyboard: [
  [
    { text: busy ? '⏳' : '🔁', callback_data: cb('rd', source, id) },
    { text: applied ? '✅ Подано ✔' : '✅ Подав', callback_data: cb('ap', source, id) },
    { text: dismissed ? '⏭ Пропущено ✔' : '⏭ Пропустити', callback_data: cb('ni', source, id) },
  ],
  [
    { text: findingRecruiter ? '⏳ Шукаю рекрутера…' : '🔍 Рекрутер', callback_data: cb('rc', source, id) },
  ],
] } });

// The Card as it should look now: Facts, Assessments, the latest Draft, Twins folded in.
export function cardText(app, lists, j) {
  const twins = app.prepare(`SELECT j.* FROM card_twins t JOIN jobs j ON j.source = t.source AND j.id = t.id
    WHERE t.card_source = ? AND t.card_id = ? ORDER BY j.source, j.id`).all(j.source, j.id);
  const r = app.prepare('SELECT result FROM assessments WHERE source = ? AND id = ?').get(j.source, j.id)?.result;
  const a = r ? JSON.parse(r) : null;
  const draft = a && latestDraft(app, j);
  if (draft) a.draft = draft;
  return renderCard(j, facts(j, app, lists), twins, a);
}
