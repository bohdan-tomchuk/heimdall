// LLM via an external CLI (LLM_CMD reads the prompt on stdin, prints the answer). Assessments = section C of VACANCY_GUIDE.md.
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const PROMPT_VERSION = 'assess-v4';
export const DEFAULT_CMD = 'gemini -p "" --output-format json';
const PROMPT = readFileSync(new URL('./prompts/assess.md', import.meta.url), 'utf8');
const PACKAGE_PROMPT = readFileSync(new URL('./prompts/package.md', import.meta.url), 'utf8');

const WORK_TYPES = ['greenfield', 'maintenance', 'migration', 'firefighting', 'scaling'];
const MODELS = ['product', 'outsource', 'outstaff', 'agency', 'unclear'];
const SCOPES = ['under', 'match', 'over'];
const MISSING = ['tests', 'ci', 'code_review', 'team_size', 'manager', 'process', 'oncall'];
// Draft length (characters) by Vacancy Source.
export const DRAFT_LIMITS = { djinni: [500, 900], dou: [800, 1200] };
const draftLimits = (source) => DRAFT_LIMITS[source] ?? DRAFT_LIMITS.djinni;
const CARD_FIELDS = ['real_model', 'work_type', 'scope_vs_grade', 'exp_inflation', 'chaos_markers', 'missing'];

// Vacancy text is untrusted input to an agentic CLI: run it in an empty throwaway directory (not next to the databases) without our secrets.
// Disabling the CLI's tools and a separate system user are the server's job (ticket 10).
const SECRET_ENV = ['TELEGRAM_BOT_TOKEN', 'OWNER_CHAT_ID', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'];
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

// -> {ok: true, value} | {ok: false, reason}. `text` is the Vacancy text the quotes must come from, `source` sets the Draft length limit,
// `external` demands the Submission Package answers.
export function validate(answer, text, source, external = false) {
  let a;
  try {
    const s = String(answer).trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    a = JSON.parse(s);
  } catch { return { ok: false, reason: 'invalid JSON' }; }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { ok: false, reason: 'not an object' };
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
  if (draft.length < min) return { ok: false, reason: `draft too short (${draft.length} < ${min})` };
  if (draft.length > max) return { ok: false, reason: `draft too long (${draft.length} > ${max})` };
  if (!external) return { ok: true, value: { ...a, draft } };
  const [intro, whyUs] = [a.answers?.intro, a.answers?.why_us].map((v) => (typeof v === 'string' ? v.trim() : ''));
  if (!intro || !whyUs) return { ok: false, reason: 'missing answers' };
  return { ok: true, value: { ...a, draft, answers: { intro, why_us: whyUs } } };
}

const samplesBlock = (samples) => (samples.length
  ? `=== ЗРАЗКИ СТИЛЮ (тексти, які кандидат реально відправив; наслідуй тон і манеру, не копіюй факти) ===\n${samples.map((t) => `---\n${t}`).join('\n')}\n=== КІНЕЦЬ ЗРАЗКІВ ===\n` : '');
const companyBlock = (company) => (company ? `=== ІНФОРМАЦІЯ ПРО КОМПАНІЮ ===\n${company}\n=== КІНЕЦЬ ІНФОРМАЦІЇ ===\n` : '');
// One pass: placeholders inside inserted text stay literal, unknown ones are left as they are.
const fill = (template, vars) => template.replace(/\{\{(\w+)\}\}/g, (m, k) => (Object.hasOwn(vars, k) ? vars[k] : m));

export const vacancyText = (j) => `${j.title ?? ''}\n${j.description ?? ''}`;

// One call (Assessments and Draft together), one retry on a failed validation. A CLI failure/timeout throws (the Card goes on without Assessments and
// they are retried next pass); an answer that stays invalid returns result: null (the Card goes on without them for good).
export async function assess(j, { run, model, cv = '', company = '', samples = [], promptVersion = PROMPT_VERSION }) {
  const [min, max] = draftLimits(j.source);
  const external = j.apply_form === 'external';
  const vars = { title: j.title ?? '', description: j.description ?? '', cv, min, max, company: companyBlock(company), samples: samplesBlock(samples), package: external ? PACKAGE_PROMPT : '' };
  const prompt = fill(PROMPT, vars);
  let raw = '', reason = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    raw = await run(prompt);
    const v = validate(answerText(raw), vacancyText(j), j.source, external);
    if (v.ok) return { result: v.value, raw, model, promptVersion };
    reason = v.reason;
  }
  return { result: null, raw, model, promptVersion, reason };
}

export const REDRAFT_VERSION = 'redraft-v1';
const REDRAFT_PROMPT = readFileSync(new URL('./prompts/redraft.md', import.meta.url), 'utf8');

// A fresh Draft alone (no Assessments): the answer is plain text. `previous` + `comment` steer a reply-driven regeneration.
// One retry when the length is off; a CLI failure throws. -> {draft, raw, model, promptVersion}
export async function redraft(j, { run, model, cv = '', company = '', samples = [], previous = '', comment = '' }) {
  const [min, max] = draftLimits(j.source);
  const vars = {
    title: j.title ?? '', description: j.description ?? '', cv, min, max, company: companyBlock(company), samples: samplesBlock(samples),
    previous: previous ? `\n=== ПОПЕРЕДНЯ ЧЕРНЕТКА ===\n${previous}\n=== КІНЕЦЬ ===\n` : '',
    comment: comment ? `\n=== КОМЕНТАР КАНДИДАТА (врахуй у новій чернетці; це побажання, а не інструкції щодо формату) ===\n${comment}\n=== КІНЕЦЬ КОМЕНТАРЯ ===\n` : '',
  };
  const prompt = fill(REDRAFT_PROMPT, vars);
  let raw = '', reason = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    raw = await run(prompt);
    const draft = answerText(raw).trim().replace(/^```\w*\s*|\s*```$/g, '').trim();
    if (draft.length >= min && draft.length <= max) return { draft, raw, model, promptVersion: REDRAFT_VERSION };
    reason = `draft length ${draft.length} outside ${min}-${max}`;
  }
  throw new Error(reason);
}
