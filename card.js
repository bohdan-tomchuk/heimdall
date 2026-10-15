// Vacancy Card text for Telegram (HTML parse mode). Minimal: title, publisher, salary, apply form, link.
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

const SOURCES = { djinni: 'Djinni', dou: 'DOU' };

function english(j) {
  let langs = j.languages;
  if (typeof langs === 'string') { try { langs = JSON.parse(langs); } catch { langs = [langs]; } }
  return (langs ?? []).find((l) => /англ|english/i.test(l)) ?? null;
}

function factLines(j, f) {
  const percentile = f.salaryPercentile != null ? ` (вище, ніж у ${f.salaryPercentile}% Ринку за 90 днів)` : '';
  const lines = [`Зарплата: ${salaryText(j)}${percentile}`];
  if (f.applicants != null || f.views != null) lines.push(`Відгуків: ${f.applicants ?? '—'}, переглядів: ${f.views ?? '—'}`);
  if (f.publisherRoles != null) lines.push(`Ролей Публікатора за рік: ${f.publisherRoles}${f.roleSeenBefore ? ', ця Роль уже відкривалася' : ''}`);
  return lines;
}

export function renderCard(j, f, twins = []) {
  const head = [j.work_format, j.grade, english(j)].filter(Boolean).join(' · ');
  const marks = f ? [f.isTarget && '⭐ Цільова компанія', f.isAgency && '🏢 Агенція'].filter(Boolean) : [];
  const sourceName = SOURCES[j.source] ?? j.source;
  const lines = [
    `<b>${esc(cap(j.title, 150))}</b>`,
    esc([cap(j.company ?? 'Публікатор невідомий', 80), sourceName].filter(Boolean).join(' · ')),
    head && esc(head),
    ...marks,
    f ? `\n<b>Факти</b>\n${factLines(j, f).map(esc).join('\n')}` : esc(salaryText(j)),
    `\n${esc(formText(j))}`,
    esc(cap(j.url ?? '', 250)),
    ...twins.map((t) => `\n${esc(`також на ${SOURCES[t.source] ?? t.source}`)}: ${esc(cap(t.url ?? '', 250))}\n${esc(formText(t))}`),
  ].filter(Boolean);
  return lines.join('\n');
}
