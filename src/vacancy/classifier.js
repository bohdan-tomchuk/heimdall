// Stack / grade classifier and Segment rule, shared by the historical parse and (later) live mode.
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

export function classify(j) {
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

  // Node in the title makes it a JS job even without a category (company boards have none).
  const nodeTitle = hits(BACK_TS, j.title).length > 0;

  let tier = null;
  if (backAll.length && frontAll.length && (jsCat || fullTitle || nodeTitle)) {
    if (fullCat || fullTitle) tier = 'high';
    else if (backTs.length && frontTs.length && titleBack === titleFront) tier = 'medium';
    // A Node job (not a frontend title) with any front framework, even only in the description, is fullstack.
    else if (backTs.length && !titleFront) tier = 'medium';
    else tier = 'low';
    // "Fullstack (Laravel + React)" with Node only in the description is not a Node job.
    if (tier !== 'low' && !backTs.length && OTHER_BACK.test(ts)) tier = 'low';
  }
  // Outside fullstack: a Node backend job ("Backend Developer (PHP)" with Node in skills is not one),
  // and a frontend job on React/Vue (Angular counts only beside one of them).
  if (tier === null && backTs.length && titleBack && !titleFront && (nodeTitle || !OTHER_BACK.test(ts))) tier = 'backend';
  if ((tier === null || tier === 'low') && titleFront && !titleBack && !fullTitle && !OTHER_BACK.test(j.title) && frontAll.some((f) => f !== 'angular')) tier = 'frontend';

  const t = j.title;
  let grade, grade_source = 'title';
  if (/\b(lead|leader|team\s*lead|tech\s*lead|teamlead|techlead|head|architect|principal|staff|cto|manager)\b|тімлід|техлід|керівник/i.test(t)) grade = 'lead+';
  else if (/\b(senior|sr)\b/i.test(t)) grade = /\b(middle|mid)\b/i.test(t) ? 'middle/senior' : 'senior';
  else if (/\b(middle|mid)\b/i.test(t)) grade = 'middle';
  else if (/strong\s+junior|\bjunior\s*\+/i.test(t)) grade = 'junior+';
  else if (/\b(junior|jr|trainee|intern)\b/i.test(t)) grade = 'junior';
  else {
    grade_source = 'experience';
    const y = j.experience_years;
    grade = y == null ? 'unknown' : y < 2 ? 'junior' : y < 5 ? 'middle' : 'senior';
  }
  return { stack_tier: tier, backend_hits: backAll, frontend_hits: frontAll, grade, grade_source };
}

const SEGMENT_GRADES = new Set(['middle', 'middle/senior', 'senior']);
const FULLSTACK = ['high', 'medium'];
const SEGMENT_TIERS = [...FULLSTACK, 'backend', 'frontend'];
// Strong Junior / Junior+ only for fullstack Node.
export const inSegment = (j) => SEGMENT_TIERS.includes(j.stack_tier) && (SEGMENT_GRADES.has(j.grade) || (j.grade === 'junior+' && FULLSTACK.includes(j.stack_tier)));
// Company boards rarely state a grade: an unknown one stays in the Segment (junior and lead+ do not).
export const inBoardSegment = (j) => inSegment(j) || (SEGMENT_TIERS.includes(j.stack_tier) && j.grade === 'unknown');

export const UKRAINE = /ukrain|україн|\b(kyiv|kiev|lviv|kharkiv|dnipro|odesa|odessa)\b|київ|львів|харків|дніпро|одес/i;
export const REMOTE = /remote|віддален|work from home|anywhere|distributed/i;
const ON_SITE = /on-?site|hybrid|in-?office|гібрид/i;
const BROAD_REGION = /worldwide|global|anywhere|europe|\beu\b|emea|\beea\b|\bcet\b|\beet\b|\bcee\b|\butc\b|\bgmt\b/i;
export const FILLER = /remote(ly)?|віддален\w*|work from home|distributed|fully|full-?time|only|[^\p{L}\p{N}]+/giu;

// Can the Owner take this posting from Ukraine? Unclear or empty locations count as yes (a missed fit costs more than a spare Card).
export function accessibleFromUkraine(j) {
  const location = (j.location ?? '').trim();
  if (!location) return true;
  return location.split(/[;|]/).some((part) => {
    if (UKRAINE.test(part)) return true;
    const remote = REMOTE.test(part) || j.work_format === 'Тільки віддалено';
    if (BROAD_REGION.test(part)) return remote || !ON_SITE.test(part);
    return remote && part.replace(FILLER, '') === ''; // "Remote" alone is open; "Remote (US)" names a place that is not Ukraine
  });
}
