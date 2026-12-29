import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { validate, DRAFT_LIMITS, assess, answerText, runCli } from '../src/card/llm.js';

const TEXT = 'We are stabilizing and improving our MVP. Node.js, 5 years.';
const good = () => ({
  work_type: ['maintenance'], chaos_markers: false, real_model: 'product', scope_vs_grade: 'match',
  exp_inflation: false, missing: ['tests'], stack_sprawl: 2,
  evidence: { work_type: 'stabilizing and improving our MVP' }, draft: 'x'.repeat(600),
});

test('valid answer passes, fenced JSON too; evidence digits are fine', () => {
  A.ok(validate(JSON.stringify(good()), TEXT, 'djinni').ok);
  A.ok(validate('```json\n' + JSON.stringify(good()) + '\n```', TEXT).ok);
  A.ok(validate(JSON.stringify({ ...good(), evidence: { exp_inflation: 'Node.js, 5 years' } }), TEXT).ok);
});

test('rejects invented quote, digits, broken JSON, missing field', () => {
  A.match(validate(JSON.stringify({ ...good(), evidence: { work_type: 'a rocket ship' } }), TEXT).reason, /not in text/);
  A.match(validate(JSON.stringify({ ...good(), missing: ['3 tests'] }), TEXT).reason, /bad missing|digits/);
  A.match(validate(JSON.stringify({ ...good(), chaos_markers: 3 }), TEXT).reason, /bad flag|digits/);
  A.equal(validate('{oops', TEXT).reason, 'invalid JSON');
  const { scope_vs_grade, ...noScope } = good();
  A.equal(validate(JSON.stringify(noScope), TEXT).reason, 'missing scope_vs_grade');
  A.equal(validate(JSON.stringify({ ...good(), real_model: 'x' }), TEXT).reason, 'bad real_model');
});

test('digits inside a non-enum Card string are rejected', () => {
  A.equal(validate(JSON.stringify({ ...good(), work_type: ['maintenance', 7] }), TEXT).ok, false);
});

test('CLI wrapper output is unwrapped', () => {
  A.equal(answerText('{"response":"hi"}'), 'hi');
  A.equal(answerText('{"result":"yo"}'), 'yo');
  A.equal(answerText('plain'), 'plain');
});

test('assess retries once on invalid answer, then gives up with null; CLI failure throws', async () => {
  const j = { title: 'T', description: TEXT };
  const answers = ['nope', JSON.stringify(good())];
  let n = 0;
  const ok = await assess(j, { run: async () => answers[n++], model: 'm' });
  A.equal(n, 2); A.ok(ok.result);
  n = 0;
  const bad = await assess(j, { run: async () => { n++; return 'nope'; }, model: 'm' });
  A.equal(n, 2); A.equal(bad.result, null);
  await A.rejects(assess(j, { run: async () => { throw new Error('timeout'); }, model: 'm' }), /timeout/);
});

test('Draft length is checked against the Source limit; empty, too short, too long rejected', () => {
  const v = (draft, source) => validate(JSON.stringify({ ...good(), draft }), TEXT, source);
  A.ok(v('x'.repeat(500), 'djinni').ok);
  A.match(v('x'.repeat(499), 'djinni').reason, /too short/);
  A.match(v('x'.repeat(901), 'djinni').reason, /too long/);
  A.equal(v('   ', 'djinni').reason, 'empty draft');
  A.equal(v(undefined, 'djinni').reason, 'empty draft');
  A.match(v('x'.repeat(600), 'dou').reason, /too short/);
  A.ok(v('x'.repeat(1200), 'dou').ok);
  A.match(v('x'.repeat(1201), 'dou').reason, /too long/);
  A.deepEqual(DRAFT_LIMITS.dou, [800, 1200]);
});

test('prompt gets CV, limits and vacancy; placeholders inside the vacancy text stay literal', async () => {
  let prompt;
  await assess({ source: 'dou', title: 'T', description: 'see {{cv}}' }, { run: async (p) => { prompt = p; return JSON.stringify({ ...good(), draft: 'x'.repeat(900), evidence: {} }); }, model: 'm', cv: 'MY CV' });
  A.match(prompt, /MY CV/); A.match(prompt, /від 800 до 1200/); A.match(prompt, /see \{\{cv\}\}/);
});

test('runCli runs in an empty throwaway directory without our secrets', async () => {
  process.env.TELEGRAM_BOT_TOKEN = 'secret';
  const out = await runCli(`node -e "console.log(process.cwd() + '|' + (process.env.TELEGRAM_BOT_TOKEN ?? 'none') + '|' + require('fs').readdirSync('.').length)"`, '');
  delete process.env.TELEGRAM_BOT_TOKEN;
  const [cwd, token, files] = out.trim().split('|');
  A.notEqual(cwd, process.cwd());
  A.equal(token, 'none');
  A.equal(files, '0');
});

test('a Draft of the wrong length is regenerated alone; the Assessments survive', async () => {
  const j = { source: 'djinni', title: 'T', description: TEXT };
  const calls = [];
  const answers = [JSON.stringify({ ...good(), draft: 'x'.repeat(957) }), 'y'.repeat(700)];
  const r = await assess(j, { run: async (p) => { calls.push(p); return answers[calls.length - 1]; }, model: 'm' });
  A.equal(calls.length, 2); A.equal(r.result.draft, 'y'.repeat(700)); A.deepEqual(r.result.work_type, ['maintenance']);
  A.match(calls[0], /цілься в ~700/);
});

test('when the regenerated Draft is also off, the Card keeps the Assessments without a Draft', async () => {
  const j = { source: 'djinni', title: 'T', description: TEXT };
  const calls = [];
  const run = async (p) => { calls.push(p); return calls.length === 1 ? JSON.stringify({ ...good(), draft: 'x'.repeat(957) }) : 'z'.repeat(950); };
  const r = await assess(j, { run, model: 'm' });
  A.equal(calls.length, 3); // assess + redraft and its one retry
  A.match(calls[2], /950 символів/);
  A.ok(r.result); A.equal(r.result.draft, undefined); A.equal(r.result.real_model, 'product');
});
