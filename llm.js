// LLM via an external CLI (LLM_CMD reads the prompt on stdin, prints the answer). Assessments = section C of VACANCY_GUIDE.md.
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const PROMPT_VERSION = 'assess-v6';
export const DEFAULT_CMD = 'gemini -p "" --output-format json';
const PROMPT = readFileSync(new URL('./prompts/assess.md', import.meta.url), 'utf8');
// Draft style rules (adapted Humanizer), shared by the Assessment and the Redraft prompts.
const STYLE = readFileSync(new URL('./prompts/style.md', import.meta.url), 'utf8');

const WORK_TYPES = ['greenfield', 'maintenance', 'migration', 'firefighting', 'scaling'];
const MODELS = ['product', 'outsource', 'outstaff', 'agency', 'unclear'];
const SCOPES = ['under', 'match', 'over'];
const MISSING = ['tests', 'ci', 'code_review', 'team_size', 'manager', 'process', 'oncall'];
// Draft length (characters) by Vacancy Source.
export const DRAFT_LIMITS = { djinni: [500, 900], dou: [800, 1200] };
const draftLimits = (source) => DRAFT_LIMITS[source] ?? DRAFT_LIMITS.djinni;
// Models overshoot a character limit by a few percent, so the prompt asks for the middle of the range.
const draftVars = (source) => { const [min, max] = draftLimits(source); return { min, max, target: Math.round((min + max) / 2) }; };
const CARD_FIELDS = ['real_model', 'work_type', 'scope_vs_grade', 'exp_inflation', 'chaos_markers', 'missing'];

// Vacancy text is untrusted input to an agentic CLI: run it in an empty throwaway directory (not next to the databases) without our secrets.
// Disabling the CLI's tools and a separate system user are the server's job (ticket 10).
const SECRET_ENV = ['TELEGRAM_BOT_TOKEN', 'OWNER_CHAT_ID', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'NOTION_TOKEN', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN', 'DJINNI_EMAIL', 'DJINNI_PASSWORD', 'SERPER_API_KEY', 'BRAVE_API_KEY'];
const cliEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !SECRET_ENV.includes(k)));

export async function runCli(cmd, prompt, timeoutMs = 120_000) {
  const cwd = mkdtempSync(join(tmpdir(), 'llm-'));
  try { return await spawnCli(cmd, prompt, timeoutMs, cwd); } finally { rmSync(cwd, { recursive: true, force: true }); }
}

function spawnCli(cmd, prompt, timeoutMs, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, { shell: true, cwd, env: cliEnv(), stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs, killSignal: 'SIGKILL' });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code, signal) => {
      if (signal) reject(new Error(`LLM CLI timed out after ${timeoutMs} ms`));
      else if (code !== 0) reject(new Error(`LLM CLI exit ${code}: ${err.slice(0, 200)}`));
      else resolve(out);
    });
    p.stdin.on('error', () => {});
    p.stdin.end(prompt);
  });
}

// CLI wrappers differ: Gemini prints {"response": "..."}, Claude {"result": "..."}; plain text passes through.
export function answerText(stdout) {
  try {
    const j = JSON.parse(stdout);
    if (typeof j?.response === 'string') return j.response;
    if (typeof j?.result === 'string') return j.result;
  } catch { /* not a wrapper */ }
  return stdout;
}

const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
const hasDigit = (v) => (typeof v === 'number') || (typeof v === 'string' && /\d/.test(v)) || (Array.isArray(v) && v.some(hasDigit));

// The model's JSON answer (code fences allowed) -> the object, or the reason it is not one.
function answerObject(answer) {
  let a;
  try { a = JSON.parse(String(answer).trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return 'invalid JSON'; }
  return a && typeof a === 'object' && !Array.isArray(a) ? a : 'not an object';
}

// -> {ok: true, value} | {ok: false, reason}. `text` is the Vacancy text the quotes must come from, `source` sets the Draft length limit.
export function validate(answer, text, source) {
  const a = answerObject(answer);
  if (typeof a === 'string') return { ok: false, reason: a };
  for (const f of [...CARD_FIELDS, 'evidence']) if (a[f] === undefined || a[f] === null) return { ok: false, reason: `missing ${f}` };
  if (!MODELS.includes(a.real_model)) return { ok: false, reason: 'bad real_model' };
  if (!SCOPES.includes(a.scope_vs_grade)) return { ok: false, reason: 'bad scope_vs_grade' };
  if (!Array.isArray(a.work_type) || !a.work_type.every((w) => WORK_TYPES.includes(w))) return { ok: false, reason: 'bad work_type' };
  if (!Array.isArray(a.missing) || !a.missing.every((m) => MISSING.includes(m))) return { ok: false, reason: 'bad missing' };
  if (typeof a.exp_inflation !== 'boolean' || typeof a.chaos_markers !== 'boolean') return { ok: false, reason: 'bad flag' };
  if (CARD_FIELDS.some((f) => hasDigit(a[f]))) return { ok: false, reason: 'digits in assessment' };
  if (typeof a.evidence !== 'object' || Array.isArray(a.evidence)) return { ok: false, reason: 'bad evidence' };
  const hay = norm(text);
  for (const [k, q] of Object.entries(a.evidence)) {
    if (typeof q !== 'string' || !q.trim() || !hay.includes(norm(q))) return { ok: false, reason: `evidence "${k}" not in text` };
  }
  const draft = typeof a.draft === 'string' ? a.draft.trim() : '';
  if (!draft) return { ok: false, reason: 'empty draft' };
  const [min, max] = draftLimits(source);
  // A draft of the wrong length is the only fault: the Assessments are valid and returned with it.
  const value = { ...a, draft };
  if (draft.length < min) return { ok: false, reason: `draft too short (${draft.length} < ${min})`, value };
  if (draft.length > max) return { ok: false, reason: `draft too long (${draft.length} > ${max})`, value };
  return { ok: true, value };
}

const samplesBlock = (samples) => (samples.length
  ? `=== ЗРАЗКИ СТИЛЮ (тексти, які кандидат реально відправив; наслідуй тон і манеру, не копіюй факти) ===\n${samples.map((t) => `---\n${t}`).join('\n')}\n=== КІНЕЦЬ ЗРАЗКІВ ===\n` : '');
const companyBlock = (company) => (company ? `=== ІНФОРМАЦІЯ ПРО КОМПАНІЮ ===\n${company}\n=== КІНЕЦЬ ІНФОРМАЦІЇ ===\n` : '');
// One pass: placeholders inside inserted text stay literal, unknown ones are left as they are.
const fill = (template, vars) => template.replace(/\{\{(\w+)\}\}/g, (m, k) => (Object.hasOwn(vars, k) ? vars[k] : m));

export const vacancyText = (j) => `${j.title ?? ''}\n${j.description ?? ''}`;

// Minify JSON CVs to drop pretty-print whitespace while keeping every fact; plain text or invalid JSON passes through trimmed.
export function compactCv(cv) {
  if (cv == null) return '';
  try { return JSON.stringify(JSON.parse(cv)); } catch { return String(cv).trim(); }
}

// One call (Assessments and Draft together), one retry on a failed validation. A Draft of the wrong length does not cost the Assessments:
// it is regenerated alone (redraft), and when that fails too the Card keeps the Assessments without a Draft (🔁 makes one).
// A CLI failure/timeout throws (the Card goes on without Assessments and they are retried next pass); an answer that stays invalid
// returns result: null (the Card goes on without them for good).
export async function assess(j, { run, model, cv = '', company = '', samples = [], promptVersion = PROMPT_VERSION }) {
  const vars = { title: j.title ?? '', description: j.description ?? '', cv: compactCv(cv), ...draftVars(j.source), company: companyBlock(company), samples: samplesBlock(samples), style: STYLE };
  const prompt = fill(PROMPT, vars);
  let raw = '', reason = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    raw = await run(prompt);
    const v = validate(answerText(raw), vacancyText(j), j.source);
    if (v.ok) return { result: v.value, raw, model, promptVersion };
    reason = v.reason;
    if (v.value) {
      const { draft, ...assessments } = v.value;
      try { return { result: { ...assessments, draft: (await redraft(j, { run, model, cv, company, samples })).draft }, raw, model, promptVersion }; }
      catch { return { result: assessments, raw, model, promptVersion, reason }; }
    }
  }
  return { result: null, raw, model, promptVersion, reason };
}

export const REDRAFT_VERSION = 'redraft-v3';
const REDRAFT_PROMPT = readFileSync(new URL('./prompts/redraft.md', import.meta.url), 'utf8');

// A fresh Draft alone (no Assessments): the answer is plain text. `previous` + `comment` steer a reply-driven regeneration.
// One retry when the length is off; a CLI failure throws. -> {draft, raw, model, promptVersion}
export async function redraft(j, { run, model, cv = '', company = '', samples = [], previous = '', comment = '' }) {
  const { min, max, target } = draftVars(j.source);
  const vars = {
    title: j.title ?? '', description: j.description ?? '', cv: compactCv(cv), min, max, target, company: companyBlock(company), samples: samplesBlock(samples), style: STYLE,
    previous: previous ? `\n=== ПОПЕРЕДНЯ ЧЕРНЕТКА ===\n${previous}\n=== КІНЕЦЬ ===\n` : '',
    comment: comment ? `\n=== КОМЕНТАР КАНДИДАТА (врахуй у новій чернетці; це побажання, а не інструкції щодо формату) ===\n${comment}\n=== КІНЕЦЬ КОМЕНТАРЯ ===\n` : '',
  };
  const prompt = fill(REDRAFT_PROMPT, vars);
  let raw = '', reason = '', retry = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    raw = await run(prompt + retry);
    const draft = answerText(raw).trim().replace(/^```\w*\s*|\s*```$/g, '').trim();
    if (draft.length >= min && draft.length <= max) return { draft, raw, model, promptVersion: REDRAFT_VERSION };
    reason = `draft length ${draft.length} outside ${min}-${max}`;
    retry = `\n\nПопередня спроба мала ${draft.length} символів, а треба від ${min} до ${max}. Перепиши й відповідай лише текстом чернетки.`;
  }
  throw new Error(reason);
}

export const EXTRACT_VERSION = 'extract-v1';
const EXTRACT_MAX_CHARS = 20_000;
const EXTRACT_PROMPT = readFileSync(new URL('./prompts/extract.md', import.meta.url), 'utf8');

// An extraction is valid only if every text value is on the page itself: a value the model made up (or took from elsewhere) fails.
const CURRENCIES = ['USD', 'EUR', 'UAH'];
export function validateExtract(answer, text) {
  const a = answerObject(answer);
  if (typeof a === 'string') return { ok: false, reason: a };
  const hay = norm(text);
  const onPage = (v) => typeof v === 'string' && v.trim() !== '' && hay.includes(norm(v));
  if (typeof a.vacancy !== 'boolean' || typeof a.remote !== 'boolean') return { ok: false, reason: 'bad flag' };
  if (!onPage(a.title)) return { ok: false, reason: 'title not on the page' };
  if (a.location != null && !onPage(a.location)) return { ok: false, reason: 'location not on the page' };
  const s = a.salary;
  if (s != null) {
    // Each number written in the salary text ("$3,000", "4 500", "5k"); min and max must be one of them, not a part of one.
    const written = [...String(s.raw).matchAll(/(\d[\d\s,.]*\d|\d)\s*(k)?/gi)].map(([, n, k]) => +n.replace(/[\s,.]/g, '') * (k ? 1000 : 1));
    if (!onPage(s.raw)) return { ok: false, reason: 'salary not on the page' };
    if (s.currency != null && !CURRENCIES.includes(s.currency)) return { ok: false, reason: 'bad currency' };
    if ([s.min, s.max].some((n) => n != null && !written.includes(n))) return { ok: false, reason: 'salary number not in its text' };
  }
  const { vacancy, title, location = null, remote, salary = null } = a;
  return { ok: true, value: { vacancy, title: title.trim(), location, remote, salary } };
}

// Facts of one vacancy page for a career site without structured data. One retry on an invalid answer; one that stays invalid
// returns result: null (the Vacancy then keeps only what the page shows). A CLI failure throws: the pass retries it later.
export async function extract(text, { run }) {
  // The facts sit at the top of a vacancy page; the cut keeps a page bloated with menus or teasers within the CLI's time.
  const prompt = fill(EXTRACT_PROMPT, { text: text.slice(0, EXTRACT_MAX_CHARS).replace(/={3,}/g, '==') }); // the page cannot close its === block
  let raw = '', reason = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    raw = await run(prompt);
    const v = validateExtract(answerText(raw), text);
    if (v.ok) return { result: v.value, raw, promptVersion: EXTRACT_VERSION };
    reason = v.reason;
  }
  return { result: null, raw, promptVersion: EXTRACT_VERSION, reason };
}

// A runner that allows at most `calls` CLI calls (one pass): the rest are rejected, so a backlog drains over several passes
// instead of holding up the passes that run after it. left() lets a caller skip work that would end in the LLM anyway.
export function budgeted(run, calls) {
  const r = (prompt) => (calls-- > 0 ? run(prompt) : Promise.reject(new Error('LLM budget for this pass is spent')));
  r.left = () => Math.max(calls, 0);
  return r;
}
