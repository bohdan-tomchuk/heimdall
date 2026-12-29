import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { runPass, initDb } from '../src/sources/live.js';
import { runBoards } from '../src/sources/boards.js';
import * as linkedin from '../src/sources/drivers/linkedin.js';
import * as site from '../src/sources/drivers/site.js';
import { renderCard, cardMarkup } from '../src/card/card.js';
import { handleUpdate } from '../src/chat/bot.js';
import { APPLICATION_DDL, REDRAFT_DDL } from '../src/applications/applications.js';
import {
  RECRUITER_DDL, normalizeLinkedInUrl, extractLinkedInUrls, directRecruiter,
  buildQueries, parseDdgHtml, parseBingHtml, validateRecruiterAnswer,
  findRecruiters, getCachedRecruiters, renderRecruiters,
} from '../src/outreach/recruiter.js';

const memDb = () => new DatabaseSync(':memory:');

// --- 1. Silent recovery mode ---

test('runPass with forceSilent catches up into DB with 0 LLM calls and 0 Cards', async () => {
  const app = memDb(), raw = memDb();
  initDb(app, raw);
  // Seed an existing live row (so it is NOT first pass) and a stuck ready row + an unassessed card.
  app.prepare("INSERT INTO live VALUES ('djinni', 1, 'https://djinni.co/jobs/1', 'sent', 0, '2026-11-10T00:00:00Z', NULL)").run();
  app.prepare("INSERT INTO live VALUES ('djinni', 2, 'https://djinni.co/jobs/2', 'ready', 0, '2026-11-12T00:00:00Z', NULL)").run();
  app.prepare("INSERT INTO jobs (source, id, url, title, company, is_active, in_export) VALUES ('djinni', 1, 'https://djinni.co/jobs/1', 'Senior Node.js', 'Acme', 1, 1)").run();
  app.prepare("INSERT INTO jobs (source, id, url, title, company, is_active, in_export) VALUES ('djinni', 2, 'https://djinni.co/jobs/2', 'Fullstack Node+React', 'Acme', 1, 1)").run();
  app.prepare("INSERT INTO cards VALUES ('djinni', 1, 100)").run();

  let llmCalls = 0, sentCards = 0;
  const stats = await runPass({
    source: 'djinni', app, raw, forceSilent: true,
    feed: async () => [{ id: 3, url: 'https://djinni.co/jobs/3' }],
    fetchPage: async (id, url) => ({ status: 200, url, html: `<html>job ${id}</html>` }),
    parse: ({ id, url }) => ({
      id, url, title: 'Senior Fullstack Node.js + React', company: 'Acme',
      is_active: 1, stack_tier: 'high', grade: 'senior', date: '2026-12-01',
    }),
    wanted: () => true,
    llm: async () => { llmCalls++; return '{}'; },
    send: async () => { sentCards++; return { message_id: 200 }; },
    edit: async () => {},
  });

  assert.equal(stats.discovered, 1);
  assert.equal(stats.sent, 0);
  assert.equal(llmCalls, 0);
  assert.equal(sentCards, 0);
  assert.equal(app.prepare('SELECT state FROM live WHERE id = 2').get().state, 'done');
  assert.equal(app.prepare('SELECT state FROM live WHERE id = 3').get().state, 'done');
  assert.equal(app.prepare('SELECT title FROM jobs WHERE id = 3').get().title, 'Senior Fullstack Node.js + React');
});

test('runBoards with forceSilent stores new postings silently and site:html skips LLM when llm=null', async () => {
  const app = memDb(), raw = memDb();
  initDb(app, raw);
  app.exec("CREATE TABLE board_state (source TEXT NOT NULL, board TEXT NOT NULL, first_pass TEXT, last_pass TEXT, on_list INTEGER NOT NULL DEFAULT 1, last_try TEXT, PRIMARY KEY (source, board)) WITHOUT ROWID");
  app.prepare("INSERT INTO board_state VALUES ('site', 'html:example.com/careers@/jobs/', '2026-11-01', '2026-11-10', 1, NULL)").run();

  let sentCards = 0;
  const get = async (id, url) => {
    if (url.endsWith('/careers')) return { status: 200, html: '<a href="/jobs/node-dev">Node Dev</a>' };
    return { status: 200, html: '<html><body><main><h1>Senior Node.js + React</h1><p>Ukraine remote</p></main></body></html>' };
  };
  await runBoards({
    rows: [{ company: 'Example', boards: [{ platform: 'site', slug: 'html:example.com/careers@/jobs/' }] }],
    drivers: {
      site: {
        ...site,
        list: (slug) => site.list(slug, { get }),
        detail: (slug, item) => site.detail(slug, item, { get, llm: null }),
      },
    },
    app, raw, forceSilent: true,
    send: async () => { sentCards++; return { message_id: 1 }; },
    edit: async () => {},
  });

  assert.equal(sentCards, 0);
  const job = app.prepare("SELECT title, description FROM jobs WHERE source = 'site'").get();
  assert.equal(job.title, 'Senior Node.js + React');
  assert.match(job.description, /Ukraine remote/);
});

// --- 2. Direct recruiter extraction ---

test('linkedin driver extracts hiring team recruiter name and normalized URL', () => {
  const html = `
    <div class="top-card-layout"></div>
    <div class="message-the-recruiter">
      <div class="base-main-card">
        <a class="base-card__full-link" href="https://ua.linkedin.com/in/olena-koval-123/?trk=public_jobs_recruiter"></a>
        <h3 class="base-main-card__title">Olena Koval</h3>
        <h4 class="base-main-card__subtitle">Senior Tech Recruiter at Preply</h4>
      </div>
    </div>
    <div class="show-more-less-html__markup"><p>Node.js and React engineer</p></div>
  `;
  const detail = linkedin.parseDetail(html);
  assert.deepEqual(detail.recruiter, {
    name: 'Olena Koval',
    title: 'Senior Tech Recruiter at Preply',
    url: 'https://ua.linkedin.com/in/olena-koval-123',
  });
  const job = linkedin.parse({ id: '999', url: 'https://www.linkedin.com/jobs/view/999', title: 'Fullstack', company: 'Preply', location: 'Remote (Ukraine)', date: '2026-12-01', detail });
  assert.equal(job.recruiter_name, 'Olena Koval');
  assert.equal(job.recruiter_url, 'https://ua.linkedin.com/in/olena-koval-123');

  const card = renderCard({ ...job, source: 'linkedin' }, null);
  assert.match(card, /Рекрутер: Olena Koval/);
  assert.match(card, /https:\/\/ua\.linkedin\.com\/in\/olena-koval-123/);
});

// --- 3. Recruiter URL normalization, parsing, validation ---

test('normalizeLinkedInUrl and extractLinkedInUrls handle subdomains and skip company pages', () => {
  assert.equal(normalizeLinkedInUrl('https://ua.linkedin.com/in/jane-doe/?trk=abc'), 'https://www.linkedin.com/in/jane-doe');
  assert.equal(normalizeLinkedInUrl('https://www.linkedin.com/company/preply/'), null);
  assert.equal(normalizeLinkedInUrl('https://example.com/in/jane'), null);
  assert.deepEqual(
    extractLinkedInUrls('Reach out at https://pl.linkedin.com/in/alex-hr/ or https://www.linkedin.com/company/acme.'),
    ['https://www.linkedin.com/in/alex-hr'],
  );
  assert.deepEqual(
    directRecruiter({ description: 'Ping https://www.linkedin.com/in/maria-ta/ for details' }),
    { name: null, url: 'https://www.linkedin.com/in/maria-ta' },
  );
});

test('buildQueries uses direct name and UA bias when relevant', () => {
  const qs = buildQueries({ source: 'djinni', company: 'Preply Inc.', location: 'Kyiv' }, { name: 'Olena Koval', url: null });
  assert.equal(qs.length, 3);
  assert.match(qs[0], /"Olena Koval" "Preply"/);
  assert.match(qs[1], /"Preply".*Ukraine/);
});

test('parseDdgHtml and parseBingHtml unwrap redirects and keep only /in/ profiles', () => {
  const ddgHtml = `
    <div class="result">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fua.linkedin.com%2Fin%2Folena-rec%2F">Olena - Tech Recruiter - Preply</a>
      <a class="result__snippet">Technical Recruiter at Preply in Kyiv</a>
    </div>
    <div class="result">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.linkedin.com%2Fcompany%2Fpreply">Preply Company</a>
    </div>
  `;
  const ddg = parseDdgHtml(ddgHtml);
  assert.equal(ddg.length, 1);
  assert.equal(ddg[0].url, 'https://www.linkedin.com/in/olena-rec');

  const b64 = Buffer.from('https://www.linkedin.com/in/ivan-ta', 'utf8').toString('base64');
  const bingHtml = `
    <li class="b_algo">
      <h2><a href="https://www.bing.com/ck/a?u=a1${b64}">Ivan - Talent Acquisition</a></h2>
      <div class="b_caption"><p>Hiring Node.js engineers</p></div>
    </li>
  `;
  const bing = parseBingHtml(bingHtml);
  assert.equal(bing.length, 1);
  assert.equal(bing[0].url, 'https://www.linkedin.com/in/ivan-ta');
});

test('validateRecruiterAnswer drops hallucinated URLs and caps at 3', () => {
  const allowed = new Set([
    'https://www.linkedin.com/in/real-1',
    'https://www.linkedin.com/in/real-2',
    'https://www.linkedin.com/in/real-3',
    'https://www.linkedin.com/in/real-4',
  ]);
  const answer = JSON.stringify({
    recruiters: [
      { name: 'Fake', role: 'HR', url: 'https://www.linkedin.com/in/hallucinated', confidence: 'high', reason: 'nope' },
      { name: 'Real 1', role: 'Tech Recruiter', url: 'https://ua.linkedin.com/in/real-1/', confidence: 'high', reason: 'Tech Recruiter в компанії' },
      { name: 'Real 2', role: 'TA', url: 'https://www.linkedin.com/in/real-2', confidence: 'medium', reason: 'TA' },
      { name: 'Real 3', role: 'HR', url: 'https://www.linkedin.com/in/real-3', confidence: 'low', reason: 'HR' },
      { name: 'Real 4', role: 'CTO', url: 'https://www.linkedin.com/in/real-4', confidence: 'low', reason: 'CTO' },
    ],
    outreach: 'Hi! Saw the Node.js role and would love to connect.',
  });
  const v = validateRecruiterAnswer(answer, allowed);
  assert.equal(v.ok, true);
  assert.equal(v.value.recruiters.length, 3);
  assert.deepEqual(v.value.recruiters.map((r) => r.name), ['Real 1', 'Real 2', 'Real 3']);
  assert.equal(v.value.recruiters[0].url, 'https://www.linkedin.com/in/real-1');
  assert.match(v.value.outreach, /Node\.js/);
});

// --- 4. Bot UX: 🔍 Рекрутер, caching, and 🔁 Оновити пошук ---

test('bot handles rc (find & cache) and rr (refresh in-place) callbacks', async () => {
  const app = memDb();
  initDb(app, memDb());
  app.exec(APPLICATION_DDL + ';' + REDRAFT_DDL + ';' + RECRUITER_DDL);
  app.prepare("INSERT INTO jobs (source, id, url, title, company, location, description, is_active, in_export) VALUES ('djinni', 42, 'https://djinni.co/jobs/42', 'Senior Node.js', 'Preply', 'Kyiv', 'Node.js + React', 1, 1)").run();
  app.prepare("INSERT INTO cards VALUES ('djinni', 42, 500)").run();

  assert.equal(cardMarkup('djinni', 42).reply_markup.inline_keyboard[1][0].callback_data, 'rc:djinni:42');

  let searchCalls = 0, llmCalls = 0;
  const sent = [], edited = [], markups = [];
  const deps = {
    app, owner: 777, cv: '{}',
    send: async (text, extra) => { sent.push({ text, extra }); return { message_id: 600 + sent.length }; },
    edit: async (mid, text, extra) => { edited.push({ mid, text, extra }); },
    setMarkup: async (mid, extra) => { markups.push({ mid, extra }); },
    answer: async () => {},
    searchRecruiters: async () => {
      searchCalls++;
      return {
        provider: 'test',
        candidates: [{ url: 'https://www.linkedin.com/in/olena-ta', title: 'Olena - Tech Recruiter at Preply', snippet: 'Kyiv, Ukraine' }],
      };
    },
    llm: async () => {
      llmCalls++;
      return JSON.stringify({
        recruiters: [{ name: 'Olena', role: 'Tech Recruiter at Preply', url: 'https://www.linkedin.com/in/olena-ta', confidence: 'high', reason: 'Tech Recruiter у Preply в Україні' }],
        outreach: 'Привіт! Побачив вакансію Senior Node.js у Preply, маю релевантний досвід з Node.js і React.',
      });
    },
  };

  // 1st click: runs search + LLM, replies to Card (500), caches in DB.
  const ok1 = await handleUpdate({ callback_query: { id: 'q1', data: 'rc:djinni:42', from: { id: 777 }, message: { message_id: 500, chat: { id: 777 } } } }, deps);
  assert.equal(ok1, true);
  assert.equal(searchCalls, 1);
  assert.equal(llmCalls, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].extra.reply_to_message_id, 500);
  assert.match(sent[0].text, /https:\/\/www\.linkedin\.com\/in\/olena-ta/);
  assert.match(sent[0].text, /Чернетка для LinkedIn/);
  assert.ok(getCachedRecruiters(app, { source: 'djinni', id: 42 }));

  // 2nd click: served from cache (no extra search or LLM calls).
  await handleUpdate({ callback_query: { id: 'q2', data: 'rc:djinni:42', from: { id: 777 }, message: { message_id: 500, chat: { id: 777 } } } }, deps);
  assert.equal(searchCalls, 1);
  assert.equal(llmCalls, 1);
  assert.equal(sent.length, 2);

  // Refresh click (rr:# resolved by recruiters.message_id): re-runs search + LLM and edits reply in place!
  const lastReplyMid = 600 + sent.length;
  await handleUpdate({ callback_query: { id: 'q3', data: 'rr:#', from: { id: 777 }, message: { message_id: lastReplyMid, chat: { id: 777 } } } }, deps);
  assert.equal(searchCalls, 2);
  assert.equal(llmCalls, 2);
  assert.equal(edited.length, 1);
  assert.equal(edited[0].mid, lastReplyMid);
});

test('findRecruiters gracefully degrades to fallback search links + outreach when 0 profiles found', async () => {
  const res = await findRecruiters(
    { source: 'dou', title: 'Fullstack Engineer', company: 'StealthCo', location: 'Remote', description: 'Node.js + Vue' },
    {
      search: async () => ({ candidates: [], provider: null }),
      llm: async () => JSON.stringify({ recruiters: [], outreach: 'Hi! Interested in the Fullstack Engineer role at StealthCo.' }),
    },
  );
  assert.equal(res.recruiters.length, 0);
  assert.match(res.fallbackLinks.google, /google\.com\/search/);
  assert.match(res.fallbackLinks.linkedin, /linkedin\.com\/search\/results\/people/);
  const html = renderRecruiters({ company: 'StealthCo' }, res);
  assert.match(html, /LinkedIn People/);
  assert.match(html, /StealthCo/);
});
