import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { runPass } from '../live.js';
import { renderCard } from '../card.js';
import * as cheerio from 'cheerio';
import * as djinni from '../drivers/djinni.js';
import * as dou from '../drivers/dou.js';

const SEGMENT = { stack_tier: 'high', grade: 'senior', is_active: 1 };
function setup(pages) { // pages: id -> job fields, '404' or 'parked'
  const app = new DatabaseSync(':memory:'), raw = new DatabaseSync(':memory:');
  const sent = [], edits = [], d = { feed: [], tgFail: false, fetches: 0 };
  const deps = () => ({
    source: d.source ?? 'djinni', app, raw,
    feed: async () => d.feed,
    catchup: async (c) => { if (d.catchupFail) throw new Error('sitemap 429'); return djinni.catchupItems(c); },
    fetchPage: async (id, url) => {
      d.fetches++;
      const p = pages[id];
      if (p === 'parked') return { status: 503, url };
      return p === '404' ? { status: 404, url } : { status: 200, url, html: JSON.stringify(p) };
    },
    parse: ({ id, url, html }) => ({ id, url, title: `T${id}`, company: 'Acme', salary_min: null, salary_max: null, ...JSON.parse(html) }),
    send: async (t) => { if (d.tgFail) throw new Error('tg down'); sent.push(t); return { message_id: 100 + sent.length }; },
    edit: async (mid, t) => { if (d.tgFail) throw new Error('tg down'); edits.push([mid, t]); },
  });
  return { app, raw, sent, edits, d, deps, run: () => runPass(deps()) };
}
const item = (id) => ({ id, url: `https://djinni.co/jobs/${id}-x/` });

test('first pass stores everything but sends no Cards; later passes send only new Segment jobs once', async () => {
  const t = setup({ 1: SEGMENT, 2: SEGMENT, 3: SEGMENT, 4: { ...SEGMENT, stack_tier: 'low' } });
  t.d.feed = [item(1), item(2)];
  await t.run();
  A.equal(t.sent.length, 0);
  A.equal(t.app.prepare('SELECT count(*) n FROM jobs').get().n, 2);
  t.d.feed = [item(1), item(2), item(3), item(4)];
  await t.run(); await t.run();
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /T3/);
  A.match(t.sent[0], /вилку не вказано/);
  A.equal(t.app.prepare('SELECT count(*) n FROM jobs').get().n, 4); // non-Segment kept, no Card
  A.equal(t.d.fetches, 4);
});

test('Telegram failure leaves the Card for the next pass', async () => {
  const t = setup({ 1: SEGMENT, 2: SEGMENT });
  t.d.feed = [item(1)]; await t.run();
  t.d.feed = [item(1), item(2)]; t.d.tgFail = true;
  A.equal((await t.run()).failed, 1);
  A.equal(t.sent.length, 0);
  t.d.tgFail = false;
  await t.run();
  A.equal(t.sent.length, 1);
  const fetches = t.d.fetches;
  await t.run();
  A.equal(t.sent.length, 1);
  A.equal(t.d.fetches, fetches); // not re-fetched on resume
});

test('parked page is retried; 404 is dropped; jobs already in jobs/raw are not rediscovered', async () => {
  const t = setup({ 1: SEGMENT, 2: 'parked', 3: '404' });
  t.d.feed = [item(1)]; await t.run();
  t.d.feed = [item(1), item(2), item(3)];
  await t.run();
  A.equal(t.app.prepare("SELECT state FROM live WHERE id = 2").get().state, 'discovered');
  A.equal(t.app.prepare("SELECT state FROM live WHERE id = 3").get().state, 'done');
  t.raw.prepare("INSERT INTO raw VALUES ('djinni', 9, 1, 200, 'u', ?, 'x')").run(gzipSync('x'));
  t.d.feed = [item(9)]; await t.run();
  A.equal(t.app.prepare('SELECT 1 FROM live WHERE id = 9').get(), undefined);
});

test('card text escapes HTML and shows salary', () => {
  const j = { title: 'A <b> & B', company: 'X', url: 'https://x/?a=1&b=2', salary_min: 3000, salary_max: 4500, salary_currency: '$' };
  A.equal(renderCard(j), '<b>A &lt;b&gt; &amp; B</b>\nX\n$3 000–4 500\n\nФорми немає — вакансія закрита\nhttps://x/?a=1&amp;b=2');
});

test('djinni feed parse', () => {
  A.deepEqual(djinni.parseFeed('<item><link>https://djinni.co/jobs/852094-media-buyer-meta/</link></item><link>http://djinni.co/jobs/</link>'),
    [{ id: 852094, url: 'https://djinni.co/jobs/852094-media-buyer-meta/' }]);
});

const form = (drv, html) => drv.applyForm(cheerio.load(html));
test('apply form detection: all four cases', () => {
  A.deepEqual(form(djinni, '<form id="apply_form"><textarea name="message"></textarea></form>'), { form: 'djinni', url: null });
  A.deepEqual(form(djinni, '<p>Ця вакансія зараз неактивна</p>'), { form: null, url: null });
  A.deepEqual(form(dou, '<a class="replied" href="#apply">Відгукнутися</a>'), { form: 'dou_internal', url: null });
  A.deepEqual(form(dou, '<a href="https://dou.ua/goto/vacancy/?url=https%3A%2F%2Facme.com%2Fjob">Відгукнутися</a>'),
    { form: 'external', url: 'https://dou.ua/goto/vacancy/?url=https%3A%2F%2Facme.com%2Fjob' });
  A.deepEqual(form(dou, '<div class="l-vacancy __inactive"></div>'), { form: null, url: null });
});

test('card shows form type, external link', () => {
  const j = { title: 'T', company: 'X', salary_min: null, salary_max: null, url: 'u' };
  A.match(renderCard({ ...j, apply_form: 'djinni' }), /Форма: Djinni/);
  A.match(renderCard({ ...j, apply_form: 'dou_internal' }), /Форма: DOU/);
  A.match(renderCard({ ...j, apply_form: 'external', apply_url: 'https://dou.ua/goto/vacancy/?a=1&b=2' }), /зовнішня[^]*goto\/vacancy\/\?a=1&amp;b=2/);
});

test('dou feed parse', () => {
  A.deepEqual(dou.parseFeed('<item><link>https://jobs.dou.ua/companies/acme/vacancies/312345/?utm_source=jobsrss</link></item><link>https://jobs.dou.ua/vacancies/</link>'),
    [{ id: 312345, url: 'https://jobs.dou.ua/companies/acme/vacancies/312345/' }]);
});

test('jobs table created before apply columns is upgraded', async () => {
  const t = setup({ 1: SEGMENT });
  t.app.exec('CREATE TABLE jobs (source TEXT, id INTEGER, PRIMARY KEY (source, id))');
  t.d.feed = [item(1)];
  await t.run();
  A.ok(t.app.prepare('PRAGMA table_info(jobs)').all().some((c) => c.name === 'apply_form'));
});

const HOURS = 3600e3;
const ago = (t, h) => t.app.prepare('UPDATE live_pass SET ok_at = ?').run(new Date(Date.now() - h * HOURS).toISOString());

test('gap > 2h: catch-up finds Vacancies missing from the feed, Cards without duplicates', async () => {
  const t = setup({ 1: SEGMENT, 2: SEGMENT, 3: SEGMENT, 4: SEGMENT, 5: SEGMENT });
  t.d.feed = [item(1)]; await t.run();
  ago(t, 3);
  t.d.feed = [item(5)]; // 2, 3, 4 scrolled out of the feed during the downtime
  await t.run(); await t.run();
  A.deepEqual(t.sent.map((x) => x.match(/T\d/)[0]).sort(), ['T2', 'T3', 'T4', 'T5']);
  A.equal(t.app.prepare('SELECT count(*) n FROM jobs').get().n, 5);
});

test('no catch-up when the last pass was recent', async () => {
  const t = setup({ 1: SEGMENT, 2: SEGMENT, 5: SEGMENT });
  t.d.feed = [item(1)]; await t.run();
  ago(t, 1);
  t.d.feed = [item(5)]; await t.run();
  A.equal(t.d.fetches, 2);
});

test('failed catch-up or banned pages: pass survives, nothing marked processed, retried later', async () => {
  const t = setup({ 1: SEGMENT, 2: 'parked', 3: SEGMENT });
  t.d.feed = [item(1)]; await t.run();
  ago(t, 3);
  const before = t.app.prepare('SELECT ok_at FROM live_pass').get().ok_at;
  t.d.feed = [item(3)]; t.d.catchupFail = true;
  await t.run();
  A.equal(t.app.prepare('SELECT ok_at FROM live_pass').get().ok_at, before); // gap still open
  t.d.catchupFail = false;
  await t.run();
  A.equal(t.app.prepare('SELECT state FROM live WHERE id = 2').get().state, 'discovered'); // 429/5xx: parked, not done
  A.equal(t.sent.length, 1);
});

test('catch-up sources: djinni id range, dou sitemap', () => {
  A.deepEqual(djinni.catchupItems({ lastId: 10, feed: [{ id: 13 }, { id: 11 }] }).map((x) => x.id), [12]);
  const xml = '<loc>https://jobs.dou.ua/companies/a/vacancies/300001/</loc><loc>https://jobs.dou.ua/companies/b/vacancies/300005/</loc><loc>https://jobs.dou.ua/companies/</loc>';
  A.deepEqual(dou.parseSitemap(xml, 300001), [{ id: 300005, url: 'https://jobs.dou.ua/companies/b/vacancies/300005/' }]);
});

const JD = 'Senior Fullstack Node.js developer: TypeScript, PostgreSQL, React, AWS, Docker, CI/CD, mentoring, code review, remote, paid vacation, insurance.';
const TWINABLE = { ...SEGMENT, description: JD, date: new Date().toISOString().slice(0, 10), title: 'Senior Fullstack Node.js Developer' };

test('Twin on another Source edits the existing Card: no new Card, once, and survives Telegram failure', async () => {
  const t = setup({ 1: TWINABLE, 2: TWINABLE, 3: SEGMENT });
  t.d.feed = [item(3)]; await t.run();
  t.d.feed = [item(1)]; await t.run();
  A.equal(t.sent.length, 1);
  t.d.source = 'dou';
  t.d.feed = [{ id: 2, url: 'https://jobs.dou.ua/companies/x/vacancies/2/' }]; await t.run(); // first DOU pass is silent
  A.equal(t.edits.length, 0);
  t.app.prepare("UPDATE live SET state = 'ready', silent = 0 WHERE source = 'dou' AND id = 2").run();
  t.d.tgFail = true; await t.run();
  A.equal(t.edits.length, 0);
  t.d.tgFail = false; await t.run(); await t.run();
  A.equal(t.sent.length, 1);
  A.equal(t.edits.length, 1);
  A.equal(t.edits[0][0], 101);
  A.match(t.edits[0][1], /Senior Fullstack/);
  A.match(t.edits[0][1], /Acme · Djinni/);
  A.match(t.edits[0][1], /також на DOU: https:\/\/jobs\.dou\.ua\/companies\/x\/vacancies\/2\//);
});

const DESC = 'We are stabilizing and improving our MVP with Node.js.';
const answer = (quote = 'stabilizing and improving our MVP') => JSON.stringify({
  work_type: ['maintenance'], chaos_markers: false, real_model: 'product', scope_vs_grade: 'match',
  exp_inflation: false, missing: ['tests'], evidence: { work_type: quote }, draft: 'd'.repeat(600),
});

test('LLM failure: Card goes with Facts, next pass edits Assessments in, no duplicate Card', async () => {
  const t = setup({ 1: SEGMENT, 2: { ...SEGMENT, description: DESC } });
  const calls = [];
  let down = true;
  const llm = async (p) => { calls.push(p); if (down) throw new Error('timeout'); return answer(); };
  const run = () => runPass({ ...t.deps(), llm, model: 'fake' });
  t.d.feed = [item(1)]; await run();
  t.d.feed = [item(1), item(2)]; await run();
  A.equal(t.sent.length, 1);
  A.doesNotMatch(t.sent[0], /Оцінки/);
  A.equal(t.edits.length, 0);
  down = false;
  await run();
  A.equal(t.edits.length, 1);
  A.match(t.edits[0][1], /Оцінки \(LLM\)[\s\S]*Модель: продукт[\s\S]*<blockquote expandable>[\s\S]*stabilizing and improving our MVP/);
  const row = t.app.prepare('SELECT * FROM assessments').get();
  A.equal(row.model, 'fake'); A.equal(row.prompt_version, 'assess-v5'); A.ok(row.raw);
  A.equal(t.sent.length, 2); // the Draft, sent as its own message once the LLM answered
  A.match(t.sent[1], /Чернетка відгуку<\/b>\n<pre>d{600}<\/pre>/);
  await run();
  A.equal(t.edits.length, 1); // done, not repeated
  A.equal(t.sent.length, 2);
});

test('Draft follows the Card in the same pass; a failed Draft send is retried without duplicating the Card', async () => {
  const t = setup({ 1: SEGMENT, 2: { ...SEGMENT, description: DESC } });
  const run = () => runPass({ ...t.deps(), llm: async () => answer(), model: 'fake' });
  t.d.feed = [item(1)]; await run();
  t.d.feed = [item(1), item(2)];
  const deps = t.deps(); let n = 0;
  const stats = await runPass({ ...deps, send: async (x) => { if (++n === 2) throw new Error('tg'); return deps.send(x); }, llm: async () => answer(), model: 'fake' });
  A.equal(stats.failed, 1); A.equal(t.sent.length, 1);
  await run(); await run();
  A.equal(t.sent.length, 2);
  A.match(t.sent[1], /<pre>/);
});

test('invalid LLM answer is retried once, then the Card goes without Assessments for good', async () => {
  const t = setup({ 1: SEGMENT, 2: { ...SEGMENT, description: DESC } });
  let n = 0;
  const llm = async () => { n++; return answer('invented quote'); };
  const run = () => runPass({ ...t.deps(), llm, model: 'fake' });
  t.d.feed = [item(1)]; await run();
  t.d.feed = [item(1), item(2)]; await run(); await run();
  A.equal(n, 2);
  A.equal(t.sent.length, 1); // no Draft either
  A.doesNotMatch(t.sent[0], /Оцінки/);
  A.equal(t.edits.length, 0);
});

test('Twin never calls the LLM', async () => {
  const t = setup({ 1: TWINABLE, 2: TWINABLE, 3: SEGMENT });
  let n = 0;
  const run = () => runPass({ ...t.deps(), llm: async () => { n++; throw new Error('down'); }, model: 'fake' });
  t.d.feed = [item(3)]; await run();
  t.d.feed = [item(1)]; await run();
  t.d.source = 'dou';
  t.d.feed = [{ id: 2, url: 'https://jobs.dou.ua/companies/x/vacancies/2/' }]; await run();
  t.app.prepare("UPDATE live SET state = 'ready', silent = 0 WHERE source = 'dou' AND id = 2").run();
  await run();
  A.equal(t.edits.length, 1);
  A.equal(t.app.prepare("SELECT count(*) n FROM assessments WHERE source = 'dou'").get().n, 0);
  A.ok(n > 0 && n <= 2 * 2); // only the Djinni Card's own attempts (pending retries stop at the first failure)
});

const COMPANY_HTML = '<html><head><meta name="description" content="Acme builds payment rails"></head><body><main>About Acme <a href="https://acme.example/">site</a> <a href="https://www.linkedin.com/company/acme">in</a></main></body></html>';

test('company info is fetched once per Publisher for 30 days and fed to the LLM', async () => {
  const t = setup({ 1: SEGMENT, 2: { ...SEGMENT, description: DESC, company_slug: 'acme' }, 3: { ...SEGMENT, description: DESC, company_slug: 'acme' } });
  const urls = [], prompts = [];
  const fetchText = async (u) => { urls.push(u); return u.includes('acme.example') ? '<body>Payments platform for banks</body>' : COMPANY_HTML; };
  const run = () => runPass({ ...t.deps(), llm: async (p) => { prompts.push(p); return answer(); }, model: 'fake', fetchText });
  t.d.feed = [item(1)]; await run();
  t.d.feed = [item(1), item(2)]; await run();
  A.deepEqual(urls, ['https://djinni.co/jobs/company-acme/', 'https://acme.example/']);
  A.match(prompts[0], /ІНФОРМАЦІЯ ПРО КОМПАНІЮ[\s\S]*Acme builds payment rails[\s\S]*Payments platform for banks/);
  t.d.feed = [item(1), item(2), item(3)]; await run();
  A.equal(urls.length, 2);
  const { companyInfo } = await import('../company.js');
  const j = { source: 'djinni', company_slug: 'acme' };
  const again = (now) => companyInfo(j, { app: t.app, fetchText, now });
  await again(Date.now() + 29 * 86_400_000);
  A.equal(urls.length, 2);
  await again(Date.now() + 31 * 86_400_000);
  A.equal(urls.length, 4);
});

test('unreachable company site or page never blocks the Card and Draft', async () => {
  const t = setup({ 1: SEGMENT, 2: { ...SEGMENT, description: DESC, company_slug: 'acme' } });
  const run = (fetchText) => runPass({ ...t.deps(), llm: async () => answer(), model: 'fake', fetchText });
  t.d.feed = [item(1)]; await run(async () => COMPANY_HTML);
  t.d.feed = [item(1), item(2)];
  await run(async (u) => { if (u.includes('acme.example')) throw new Error('down'); return COMPANY_HTML; });
  A.equal(t.sent.length, 2); // Card + Draft
  A.match(t.app.prepare('SELECT info FROM companies').get().info, /Acme builds payment rails/);
});

test('company page failure is not cached and the Card still goes', async () => {
  const t = setup({ 1: SEGMENT, 2: { ...SEGMENT, description: DESC, company_slug: 'acme' } });
  const run = () => runPass({ ...t.deps(), llm: async () => answer(), model: 'fake', fetchText: async () => { throw new Error('HTTP 503'); } });
  t.d.feed = [item(1)]; await run();
  t.d.feed = [item(1), item(2)]; await run();
  A.equal(t.sent.length, 2);
  A.equal(t.app.prepare('SELECT count(*) n FROM companies').get().n, 0);
});

const PROFILE = {
  salary: { middle: '$3500–4500', senior: '$5000–6500' }, notice_period: '2 weeks', english: 'B2',
  location: 'Kyiv', status: 'b2b', format: 'remote', links: ['https://github.com/me'],
};
const EXTERNAL = { ...SEGMENT, description: DESC, apply_form: 'external', apply_url: 'https://ats.example/apply' };
const answerExt = () => JSON.stringify({ ...JSON.parse(answer()), answers: { intro: 'Hi, I build Node.js.', why_us: 'Because MVP.' } });

for (const [grade, want] of [['middle', '$3500–4500'], ['senior', '$5000–6500'], ['middle/senior', '$5000–6500']]) {
  test(`Submission Package for ${grade} carries the Profile salary, only for external forms`, async () => {
    const t = setup({ 1: SEGMENT, 2: { ...EXTERNAL, grade }, 3: { ...EXTERNAL, apply_form: 'djinni', grade } });
    const run = () => runPass({ ...t.deps(), llm: async (p) => (p.includes('"answers"') ? answerExt() : answer()), model: 'fake', loadProfile: () => PROFILE });
    t.d.feed = [item(1)]; await run();
    t.d.feed = [item(1), item(2), item(3)]; await run(); await run();
    const pkgs = t.sent.filter((s) => s.startsWith('<b>Пакет подачі'));
    A.equal(pkgs.length, 1);
    A.match(pkgs[0], new RegExp(`Очікувана зарплата</b>\\n<pre>${want.replace("$", "\\$")}</pre>`));
    A.match(pkgs[0], /Intro<\/b>\n<pre>Hi, I build Node\.js\.<\/pre>/);
    A.match(pkgs[0], /Notice period<\/b>\n<pre>2 weeks<\/pre>/);
    A.match(pkgs[0], /d{600}/);
  });
}

test('missing profile.json: error in the log, Card and Draft still go, Package follows once the Profile appears', async () => {
  const t = setup({ 1: SEGMENT, 2: EXTERNAL });
  const logs = []; let profile = false;
  const run = () => runPass({ ...t.deps(), llm: async (p) => (p.includes('"answers"') ? answerExt() : answer()), model: 'fake', log: (m) => logs.push(m),
    loadProfile: () => { if (!profile) throw new Error('profile not found at profile.json'); return PROFILE; } });
  t.d.feed = [item(1)]; await run();
  t.d.feed = [item(1), item(2)]; await run();
  A.equal(t.sent.length, 2); // Card + Draft
  A.ok(logs.some((l) => /Submission Package skipped: profile not found/.test(l)));
  profile = true; await run();
  A.equal(t.sent.length, 3);
  A.match(t.sent[2], /^<b>Пакет подачі/);
});

test('strict experience above the Owner\'s years: no Card (Djinni cannot apply); not strict or no Profile: Card', async () => {
  const strict = { ...SEGMENT, experience_years: 6, experience_strict: 1 };
  const t = setup({ 1: SEGMENT, 2: strict, 3: { ...strict, experience_strict: 0 }, 4: { ...strict, experience_years: 5 } });
  t.d.feed = [item(1)]; await t.run();
  t.d.feed = [item(1), item(2), item(3), item(4)];
  await runPass({ ...t.deps(), loadProfile: () => ({ experience_years: 5 }) });
  A.deepEqual(t.sent.map((x) => x.match(/T\d/)[0]), ['T3', 'T4']);
  const u = setup({ 1: SEGMENT, 2: strict });
  u.d.feed = [item(1)]; await u.run();
  u.d.feed = [item(1), item(2)];
  await runPass({ ...u.deps(), loadProfile: () => { throw new Error('no profile'); } });
  A.equal(u.sent.length, 1);
});

test('Card quotes evidence only for raised flags, so "ні" never sits next to a supporting quote', () => {
  const a = { real_model: 'outstaff', work_type: ['maintenance'], scope_vs_grade: 'match', exp_inflation: false, chaos_markers: false, missing: [],
    evidence: { work_type: 'legacy code', exp_inflation: '6+ years', chaos_markers: 'Jira' } };
  const text = renderCard({ title: 'T', source: 'djinni' }, null, [], a);
  A.match(text, /Тип роботи: «legacy code»/);
  A.doesNotMatch(text, /Інфляція досвіду: «/);
  A.doesNotMatch(text, /Ознаки хаосу: «/);
  A.match(renderCard({ title: 'T', source: 'djinni' }, null, [], { ...a, exp_inflation: true }), /Інфляція досвіду: «6\+ years»/);
});
