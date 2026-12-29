import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { compactCv, assess, redraft } from '../src/card/llm.js';
import { findRecruiters, RECRUITER_DDL } from '../src/outreach/recruiter.js';
import { handleUpdate, REDRAFT_DDL } from '../src/chat/bot.js';
import { JOBS_DDL } from '../src/storage/store.js';
import { CARD_DDL, ASSESS_DDL } from '../src/sources/live.js';
import { COMPANY_DDL } from '../src/vacancy/company.js';
import { APPLICATION_DDL } from '../src/applications/applications.js';

const PRETTY_CV = JSON.stringify({
  name: 'Bohdan Tomchuk',
  role: 'Full-stack Engineer',
  skills: { 'Node.js': 6, React: 5, Vue: 4 },
  experience: [
    { domain: 'e-commerce', highlights: ['Migrated monolith to microservices', 'Cut p95 latency by 40%'] },
  ],
}, null, 2);

test('compactCv minifies JSON CV strings without losing facts and trims non-JSON', () => {
  const compacted = compactCv(PRETTY_CV);
  A.ok(!compacted.includes('\n'));
  A.ok(Buffer.byteLength(compacted, 'utf8') < Buffer.byteLength(PRETTY_CV, 'utf8'));
  A.deepEqual(JSON.parse(compacted), JSON.parse(PRETTY_CV));

  A.equal(compactCv('  \n {"a": 1, "b": [2]} \n '), '{"a":1,"b":[2]}');
  A.equal(compactCv('  Plain text CV\n  Node.js 6y  '), 'Plain text CV\n  Node.js 6y');
  A.equal(compactCv('  {broken json  '), '{broken json');
  A.equal(compactCv('   '), '');
  A.equal(compactCv(null), '');
  A.equal(compactCv(undefined), '');
});

test('assess, redraft, and findRecruiters compact JSON CVs in prompts', async () => {
  const minified = compactCv(PRETTY_CV);
  const job = { source: 'djinni', title: 'Senior Node.js', company: 'Acme', location: 'Remote', description: 'Node.js MVP work.' };

  let assessPrompt = '';
  const goodAssess = JSON.stringify({
    work_type: ['maintenance'], chaos_markers: false, real_model: 'product', scope_vs_grade: 'match',
    exp_inflation: false, missing: [], evidence: { work_type: 'Node.js MVP work.' }, draft: 'x'.repeat(600),
  });
  await assess(job, { run: async (p) => { assessPrompt = p; return goodAssess; }, model: 'm', cv: PRETTY_CV });
  A.ok(assessPrompt.includes(minified));
  A.ok(!assessPrompt.includes(PRETTY_CV));

  let redraftPrompt = '';
  await redraft(job, { run: async (p) => { redraftPrompt = p; return 'x'.repeat(600); }, model: 'm', cv: PRETTY_CV });
  A.ok(redraftPrompt.includes(minified));
  A.ok(!redraftPrompt.includes(PRETTY_CV));

  let recruiterPrompt = '';
  await findRecruiters(job, {
    cv: PRETTY_CV,
    search: async () => ({ candidates: [{ url: 'https://www.linkedin.com/in/rec-1', title: 'Rec 1', snippet: 'Acme' }], provider: 'test' }),
    llm: async (p) => {
      recruiterPrompt = p;
      return JSON.stringify({ recruiters: [], outreach: 'Hi!' });
    },
  });
  A.ok(recruiterPrompt.includes(minified));
  A.ok(!recruiterPrompt.includes(PRETTY_CV));
});

test('prompts/style.md is compressed under 5000 bytes while preserving all rules and banned phrases', () => {
  const style = readFileSync(new URL('../prompts/style.md', import.meta.url), 'utf8');
  const bytes = Buffer.byteLength(style, 'utf8');
  A.ok(bytes < 5000, `Expected style.md < 5000 bytes, got ${bytes}`);
  A.ok(bytes >= 3000, `Expected style.md >= 3000 bytes, got ${bytes}`);

  const trimmed = style.trim();
  A.ok(trimmed.startsWith('=== ПРАВИЛА СТИЛЮ ЧЕРНЕТКИ ==='));
  A.ok(trimmed.endsWith('=== КІНЕЦЬ ПРАВИЛ СТИЛЮ ==='));

  for (const num of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 22, 23, 25]) {
    A.ok(style.includes(`§${num}`), `Missing §${num}`);
  }

  const requiredTokens = [
    '«ЗРАЗКИ СТИЛЮ»',
    '«ІНФОРМАЦІЯ ПРО КОМПАНІЮ»',
    'When not to act',
    '—', '–', '--', 'full-stack', 'e-commerce',
    'not X but Y', 'not just', 'not only', 'not merely', 'не просто X, а Y', 'це не X, це Y', 'не лише..., а й...',
    'That distinction matters.', 'This shows my ability to...', 'No downtime. No rollbacks.', 'ALL CAPS',
    'the real question is', 'at its core', 'what really matters', 'fundamentally', 'the heart of the matter',
    'по суті', 'насправді головне', 'серце продукту',
    'Let me tell you', "here's what you need to know", 'Honestly?', "Here's the thing", "Let's be honest", 'Скажу чесно', 'Ось що важливо',
    "This isn't about", "I'm not saying", 'To be clear', "Don't get me wrong", 'Не хочу сказати, що...',
    'could potentially', 'might arguably', 'in some cases it may',
    'long-term contract', 'contract is long term', 'third-party',
    'actually', 'additionally', 'align with', 'aligns well with', 'bolstered', 'crucial', 'deep dive', 'delve',
    'enhance', 'garner', 'highlight', 'intricate', 'key', 'landscape', 'leverage', 'meticulous', 'pivotal',
    'robust', 'seamless', 'showcase', 'spearhead', 'strongly matches', 'testament', 'underscore', 'valuable',
    'vibrant', 'passionate', 'fits directly into your approach',
    'активно', 'успішно', 'ефективно', 'ключовий', 'тісно перетинається', 'сучасні рішення', 'динамічна команда',
    'plays a key role', 'a pivotal moment', 'setting the stage for', 'reflects a broader',
    "I'm confident I would be a great addition", 'зроблю вагомий внесок',
    'associated with', 'in connection with', 'linked to', "пов'язаний з",
    'ensuring', 'highlighting', 'emphasizing', 'reflecting', 'contributing to', 'fostering', 'showcasing',
    'забезпечуючи', 'демонструючи',
    'rich', 'profound', 'exemplifies', 'commitment to', 'renowned', 'groundbreaking', 'diverse array',
    'cutting-edge', 'world-class', 'провідна компанія', 'інноваційний',
    'recognized by', 'as industry experts note',
    'serves as', 'stands as', 'functions as', 'boasts', 'features', 'offers',
    'I hope this helps', 'Certainly', 'Great question', 'Would you like...', '[metric]',
    'Happy to talk through any of it.', 'Буду радий поспілкуватися.',
    'based on available information', 'while details are limited', 'it appears that', 'likely',
    'In this letter I will...', 'As you can see from my CV', 'Below I describe...', 'У цьому листі...',
  ];
  for (const token of requiredTokens) {
    A.ok(style.includes(token), `Missing required style token: ${token}`);
  }
});

test('bot.js uses recruiterLlm/recruiterModel for findRecruiters separately from llm/model for redraft', async () => {
  const app = new DatabaseSync(':memory:');
  app.exec([JOBS_DDL, CARD_DDL, ASSESS_DDL, COMPANY_DDL, REDRAFT_DDL, APPLICATION_DDL, RECRUITER_DDL].join(';'));
  app.prepare("INSERT INTO jobs (source, id, url, title, company, location, description) VALUES ('djinni', 11, 'u', 'Node Dev', 'Acme', 'Kyiv', 'Node.js')").run();
  app.prepare("INSERT INTO cards VALUES ('djinni', 11, 500)").run();
  app.prepare("INSERT INTO assessments VALUES ('djinni', 11, 'main-model', 'assess-v6', 'raw', ?, 't')").run(
    JSON.stringify({ real_model: 'product', work_type: [], scope_vs_grade: 'match', exp_inflation: false, chaos_markers: false, missing: [], evidence: {}, draft: 'old draft' }),
  );

  const mainCalls = [];
  const recruiterCalls = [];
  const sent = [];
  const edits = [];
  const deps = {
    app,
    owner: 99,
    model: 'main-model',
    recruiterModel: 'recruiter-model',
    cv: '{"skills":["Node.js"]}',
    send: async (text, extra) => { sent.push({ text, extra }); return { message_id: 600 + sent.length }; },
    edit: async (mid, text, extra) => { edits.push({ mid, text, extra }); },
    setMarkup: async () => {},
    answer: async () => {},
    searchRecruiters: async () => ({
      provider: 'test',
      candidates: [{ url: 'https://www.linkedin.com/in/anna-hr', title: 'Anna - Tech Recruiter at Acme', snippet: 'Kyiv' }],
    }),
    llm: async (p) => { mainCalls.push(p); return 'Привіт! '.padEnd(600, 'x'); },
    recruiterLlm: async (p) => {
      recruiterCalls.push(p);
      return JSON.stringify({
        recruiters: [{ name: 'Anna', role: 'Tech Recruiter', url: 'https://www.linkedin.com/in/anna-hr', confidence: 'high', reason: 'Tech Recruiter at Acme' }],
        outreach: 'Hi Anna, interested in Node Dev at Acme.',
      });
    },
  };

  // Recruiter search (rc) and refresh (rr) must use recruiterLlm + recruiterModel, not llm.
  A.equal(await handleUpdate({ callback_query: { id: 'q1', from: { id: 99 }, message: { chat: { id: 99 }, message_id: 500 }, data: 'rc:djinni:11' } }, deps), true);
  A.equal(recruiterCalls.length, 1);
  A.equal(mainCalls.length, 0);
  const cachedRow = app.prepare('SELECT model FROM recruiters WHERE source = ? AND id = ?').get('djinni', 11);
  A.equal(cachedRow.model, 'recruiter-model');

  const replyMid = 600 + sent.length;
  A.equal(await handleUpdate({ callback_query: { id: 'q2', from: { id: 99 }, message: { chat: { id: 99 }, message_id: replyMid }, data: 'rr:djinni:11' } }, deps), true);
  A.equal(recruiterCalls.length, 2);
  A.equal(mainCalls.length, 0);

  // Redraft (rd) must still use llm + model, not recruiterLlm.
  A.equal(await handleUpdate({ callback_query: { id: 'q3', from: { id: 99 }, message: { chat: { id: 99 }, message_id: 500 }, data: 'rd:djinni:11' } }, deps), true);
  A.equal(mainCalls.length, 1);
  A.equal(recruiterCalls.length, 2);
  const redraftRow = app.prepare('SELECT model FROM redrafts WHERE source = ? AND id = ?').get('djinni', 11);
  A.equal(redraftRow.model, 'main-model');

  // Omitting recruiterLlm/recruiterModel falls back to llm/model.
  app.prepare('DELETE FROM recruiters').run();
  const fallbackMainCalls = [];
  const fallbackDeps = {
    ...deps,
    recruiterLlm: undefined,
    recruiterModel: undefined,
    llm: async (p) => {
      fallbackMainCalls.push(p);
      return JSON.stringify({
        recruiters: [{ name: 'Anna', role: 'Tech Recruiter', url: 'https://www.linkedin.com/in/anna-hr', confidence: 'high', reason: 'Tech Recruiter at Acme' }],
        outreach: 'Hi Anna, interested in Node Dev at Acme.',
      });
    },
  };
  A.equal(await handleUpdate({ callback_query: { id: 'q4', from: { id: 99 }, message: { chat: { id: 99 }, message_id: 500 }, data: 'rc:djinni:11' } }, fallbackDeps), true);
  A.equal(fallbackMainCalls.length, 1);
  A.equal(recruiterCalls.length, 2);
  A.equal(app.prepare('SELECT model FROM recruiters WHERE source = ? AND id = ?').get('djinni', 11).model, 'main-model');
});

test('llm-run passes --disable-slash-commands and .env.example documents LLM_CMD_RECRUITER', () => {
  const llmRun = readFileSync(new URL('../deploy/llm-run', import.meta.url), 'utf8');
  A.match(llmRun, /--disable-slash-commands/);

  const envExample = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  A.ok(envExample.includes(`LLM_CMD_RECRUITER="env LLM_MODELS='gemini-4-neon-medium|gemini-4-carbon-medium' /usr/local/bin/llm-run"`));
  A.match(envExample, /^LLM_CMD_RECRUITER=/m);
});
