// Vacancy Card text for Telegram (HTML parse mode). Minimal: title, publisher, salary, apply form, link.
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ' ');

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
    case 'external': return `Форма: зовнішня — ${cv}\n${j.apply_url}`;
    default: return 'Форми немає — вакансія закрита';
  }
}

export const renderCard = (j) =>
  `<b>${esc(j.title)}</b>\n${esc(j.company ?? 'Публікатор невідомий')}\n${esc(salaryText(j))}\n${esc(formText(j))}\n${esc(j.url)}`;
