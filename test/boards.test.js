import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseBoards, runBoards } from '../boards.js';
import { accessibleFromUkraine } from '../classifier.js';
import * as greenhouse from '../drivers/greenhouse.js';
import * as lever from '../drivers/lever.js';
import * as recruitee from '../drivers/recruitee.js';
import * as smartrecruiters from '../drivers/smartrecruiters.js';
import * as teamtailor from '../drivers/teamtailor.js';
import * as workday from '../drivers/workday.js';

test('board list: comments, several boards per line', () => {
  const rows = parseBoards('# my boards\n\nN-iX | greenhouse:nix\nAcme Corp | greenhouse:acme greenhouse:acme-ua # two\n');
  A.deepEqual(rows, [
    { company: 'N-iX', boards: [{ platform: 'greenhouse', slug: 'nix' }] },
    { company: 'Acme Corp', boards: [{ platform: 'greenhouse', slug: 'acme' }, { platform: 'greenhouse', slug: 'acme-ua' }] },
  ]);
});

test('board list: broken line and unknown platform fail with the line number', () => {
  A.throws(() => parseBoards('A | greenhouse:a\nno separator here'), /line 2/);
  A.throws(() => parseBoards('\nA | greenhouse'), /line 2/);
  A.throws(() => parseBoards('A | taleo:a'), /line 1.*taleo/);
});

test('greenhouse parse: real posting fixture', () => {
  const posting = JSON.parse(readFileSync(new URL('./fixtures/greenhouse-posting.json', import.meta.url), 'utf8'));
  const j = greenhouse.parse(posting, { company: 'N-iX' });
  A.equal(j.id, String(posting.id));
  A.equal(j.title, 'Junior Data Engineer (6-Month Engagement)');
  A.equal(j.company, 'N-iX');
  A.equal(j.location, 'Poland; Ukraine');
  A.equal(j.date, '2026-10-01');
  A.equal(j.apply_form, 'external');
  A.equal(j.apply_url, posting.absolute_url);
  A.equal(j.url, posting.absolute_url);
  A.match(j.description, /^N-iX is looking for a Junior Data Engineer/);
  A.ok(!/[<>]|&lt;/.test(j.description));
  A.equal(j.experience_years, 1);
});

const post = (id, title = `Fullstack Node React Senior ${id}`) => ({
  id, title, absolute_url: `https://x/${id}`, location: { name: 'Remote' }, first_published: '2026-10-01T00:00:00-04:00',
  content: '&lt;p&gt;Node.js and React. 5 years of experience&lt;/p&gt;',
});

function setup(boardsBySlug) {
  const app = new DatabaseSync(':memory:'), raw = new DatabaseSync(':memory:');
  const sent = [];
  const d = { boards: boardsBySlug, fail: new Set(), logs: [] };
  const run = (rows) => runBoards({
    rows, app, raw,
    drivers: { greenhouse: { ...greenhouse, list: async (slug) => { if (d.fail.has(slug)) throw new Error('HTTP 500'); return d.boards[slug].map((p) => ({ id: String(p.id), url: p.absolute_url, posting: p })); } } },
    send: async (t) => { sent.push(t); return { message_id: 100 + sent.length }; },
    edit: async () => {}, log: (m) => { d.logs.push(m); if (process.env.V) console.log(m); },
  });
  return { app, raw, sent, d, run };
}
const rows = (...slugs) => slugs.map((s) => ({ company: `Co ${s}`, boards: [{ platform: 'greenhouse', slug: s }] }));

test('boards pass: first pass of a board is silent, a new Segment posting then gets a Card once', async () => {
  const t = setup({ a: [post(1), post(2)] });
  await t.run(rows('a'));
  A.equal(t.sent.length, 0);
  A.equal(t.app.prepare('SELECT count(*) n FROM jobs').get().n, 2);
  A.equal(t.app.prepare('SELECT board FROM jobs WHERE id = 1').get().board, 'a');
  A.equal(t.raw.prepare('SELECT count(*) n FROM raw').get().n, 2);
  t.d.boards.a = [post(1), post(2), post(3)];
  await t.run(rows('a')); await t.run(rows('a'));
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /Senior 3/);
  A.match(t.sent[0], /Co a · Greenhouse/);
});

test('a board added later is silent even though the Source already has Vacancies', async () => {
  const t = setup({ a: [post(1)], b: [post(10), post(11)] });
  await t.run(rows('a'));
  t.d.boards.a = [post(1), post(2)];
  await t.run(rows('a', 'b'));
  A.equal(t.sent.length, 1); // only a's new posting
  A.match(t.sent[0], /Senior 2/);
  t.d.boards.b = [post(10), post(11), post(12)];
  await t.run(rows('a', 'b'));
  A.equal(t.sent.length, 2);
  A.match(t.sent[1], /Senior 12/);
});

test('a failing board is logged and does not stop the others', async () => {
  const t = setup({ a: [post(1)], b: [post(10)] });
  await t.run(rows('a', 'b'));
  t.d.fail.add('a');
  t.d.boards.b = [post(10), post(11)];
  await t.run(rows('a', 'b'));
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /Senior 11/);
  A.ok(t.d.logs.some((l) => /greenhouse:a/.test(l) && /HTTP 500/.test(l)));
});

test('unknown grade posting of a board is in the Segment; junior and lead are not', async () => {
  const t = setup({ a: [post(1)] });
  await t.run(rows('a'));
  t.d.boards.a = [post(1), post(2, 'Fullstack Node React Developer'), post(3, 'Junior Fullstack Node React'), post(4, 'Lead Fullstack Node React')];
  for (const p of t.d.boards.a) if (p.id === 2) p.content = '&lt;p&gt;Node.js and React.&lt;/p&gt;';
  await t.run(rows('a'));
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /Developer/);
});

test('accessibleFromUkraine: locations', () => {
  const ok = (location) => accessibleFromUkraine({ location });
  A.equal(ok('Kyiv'), true);
  A.equal(ok('Remote (Ukraine)'), true);
  A.equal(ok('Remote (Europe)'), true);
  A.equal(ok('EMEA'), true);
  A.equal(ok('Worldwide'), true);
  A.equal(ok('Remote (CET±2)'), true);
  A.equal(ok('Poland; Ukraine'), true);
  A.equal(ok('Remote'), true);
  A.equal(ok(''), true);
  A.equal(ok(null), true);
  A.equal(ok('Remote (US)'), false);
  A.equal(ok('Remote - Canada'), false);
  A.equal(ok('LATAM'), false);
  A.equal(ok('Barcelona, on-site'), false);
  A.equal(ok('Berlin (Hybrid)'), false);
});

test('boards pass: on-site Segment posting is stored without a Card, remote Europe gets one', async () => {
  const t = setup({ a: [post(1)] });
  await t.run(rows('a'));
  const at = (id, location) => ({ ...post(id), location: { name: location } });
  t.d.boards.a = [post(1), at(2, 'Barcelona, on-site'), at(3, 'Remote (Europe)')];
  await t.run(rows('a'));
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /Senior 3/);
  A.equal(t.app.prepare('SELECT count(*) n FROM jobs WHERE id = 2').get().n, 1);
});

const closedAt = (t, id) => t.app.prepare('SELECT closed_at c FROM jobs WHERE id = ?').get(id).c;

test('lifecycle: a vanished posting is closed, a returned one is reopened, nothing is deleted', async () => {
  const t = setup({ a: [post(1), post(2)] });
  await t.run(rows('a'));
  t.d.boards.a = [post(1)];
  await t.run(rows('a'));
  A.equal(closedAt(t, 1), null);
  A.ok(closedAt(t, 2));
  A.equal(t.app.prepare('SELECT closed_estimated e FROM jobs WHERE id = 2').get().e, null);
  t.d.boards.a = [post(1), post(2)];
  await t.run(rows('a'));
  A.equal(closedAt(t, 2), null);
  A.equal(t.app.prepare('SELECT count(*) n FROM jobs').get().n, 2);
  A.equal(t.sent.length, 0);
});

test('lifecycle: a failed board closes nothing', async () => {
  const t = setup({ a: [post(1), post(2)] });
  await t.run(rows('a'));
  t.d.fail.add('a');
  await t.run(rows('a'));
  A.equal(closedAt(t, 1), null);
  A.equal(closedAt(t, 2), null);
});

test('lifecycle: changed content is a new Revision without a Card', async () => {
  const t = setup({ a: [post(1), post(2)] });
  await t.run(rows('a'));
  t.d.boards.a = [post(1), { ...post(2), content: '&lt;p&gt;Node.js and React. 5 years of experience. New perks&lt;/p&gt;' }];
  await t.run(rows('a')); await t.run(rows('a'));
  A.deepEqual(t.raw.prepare('SELECT revision FROM raw WHERE id = 2 ORDER BY revision').all().map((r) => r.revision), [1, 2]);
  A.equal(t.raw.prepare('SELECT count(*) n FROM raw WHERE id = 1').get().n, 1);
  A.match(t.app.prepare('SELECT description d FROM jobs WHERE id = 2').get().d, /New perks/);
  A.equal(t.sent.length, 0);
});

test('lifecycle: an edit that brings a posting into the Segment gives a Card once', async () => {
  const t = setup({ a: [post(1), post(2, 'Fullstack Node React Junior')] });
  await t.run(rows('a'));
  A.equal(t.app.prepare('SELECT in_export e FROM jobs WHERE id = 2').get().e, 0);
  t.d.boards.a = [post(1), post(2, 'Fullstack Node React Senior')];
  await t.run(rows('a')); await t.run(rows('a'));
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /Senior/);
  A.equal(t.app.prepare('SELECT in_export e FROM jobs WHERE id = 2').get().e, 1);
});

test('lifecycle: a board dropped from the list is frozen; when it returns its first pass is silent', async () => {
  const t = setup({ a: [post(1)], b: [post(10), post(11)] });
  await t.run(rows('a', 'b'));
  t.d.boards.b = [post(10)];
  const lastPassOfB = t.app.prepare("SELECT last_pass p FROM board_state WHERE board = 'b'").get().p;
  await t.run(rows('a'));
  A.equal(closedAt(t, 11), null);
  A.equal(closedAt(t, 10), null);
  t.d.boards.b = [post(10), post(12), post(13)];
  await t.run(rows('a', 'b'));
  A.equal(t.sent.length, 0);
  A.ok(closedAt(t, 11));
  A.equal(t.app.prepare('SELECT count(*) n FROM jobs WHERE id = 10').get().n, 1);
  // vanished while frozen: closed at the board's last pass before the drop, marked estimated
  A.equal(closedAt(t, 11), lastPassOfB);
  A.equal(t.app.prepare('SELECT closed_estimated e FROM jobs WHERE id = 11').get().e, 1);
  t.d.boards.b = [post(10), post(12), post(13), post(14)];
  await t.run(rows('a', 'b'));
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /Senior 14/);
});

const leverPosting = () => JSON.parse(readFileSync(new URL('./fixtures/lever-posting.json', import.meta.url), 'utf8'));

test('lever parse: real posting fixture', () => {
  const posting = leverPosting();
  const j = lever.parse(posting, { company: 'ELEKS' });
  A.equal(j.id, posting.id);
  A.equal(j.title, posting.text);
  A.equal(j.company, 'ELEKS');
  A.equal(j.location, 'Remote (Ukraine)');
  A.equal(j.work_format, 'Тільки віддалено');
  A.equal(j.date, new Date(posting.createdAt).toISOString().slice(0, 10));
  A.equal(j.apply_form, 'external');
  A.equal(j.apply_url, posting.applyUrl);
  A.equal(j.url, posting.hostedUrl);
  A.match(j.description, /^ELEKS Quality Assurance Office is looking/);
  A.match(j.description, /REQUIREMENTS\n• Strong SQL skills/);
  A.ok(!/[<>]|&nbsp;/.test(j.description));
  A.ok(j.skills.includes('Strong SQL skills'));
});

test('lever list: falls back to the EU host on 404', async () => {
  const asked = [];
  const get = async (id, url) => { asked.push(url); return url.includes('api.eu.') ? { status: 200, html: JSON.stringify([leverPosting()]) } : { status: 404 }; };
  const items = await lever.list('eleks', { get });
  A.equal(items.length, 1);
  A.equal(items[0].id, leverPosting().id);
  A.deepEqual(asked, ['https://api.lever.co/v0/postings/eleks?mode=json', 'https://api.eu.lever.co/v0/postings/eleks?mode=json']);
  await A.rejects(lever.list('x', { get: async () => ({ status: 500 }) }), /HTTP 500/);
});

test('boards list accepts lever; a lever pass stores board Vacancies and the Card names the Source', async () => {
  A.deepEqual(parseBoards('Ajax Systems | lever:ajax'), [{ company: 'Ajax Systems', boards: [{ platform: 'lever', slug: 'ajax' }] }]);
  const app = new DatabaseSync(':memory:'), raw = new DatabaseSync(':memory:');
  const sent = [];
  let postings = [leverPosting()];
  const run = () => runBoards({
    rows: [{ company: 'ELEKS', boards: [{ platform: 'lever', slug: 'eleks' }] }], app, raw,
    drivers: { lever: { ...lever, list: async () => postings.map((p) => ({ id: p.id, url: p.hostedUrl, posting: p })) } },
    send: async (t) => { sent.push(t); return { message_id: 100 + sent.length }; }, edit: async () => {}, log: () => {},
  });
  await run();
  const row = app.prepare("SELECT source, board, company FROM jobs").get();
  A.deepEqual({ ...row }, { source: 'lever', board: 'eleks', company: 'ELEKS' });
  A.equal(raw.prepare('SELECT count(*) n FROM raw').get().n, 1);
  A.equal(sent.length, 0);
});

const recruiteeOffer = () => JSON.parse(readFileSync(new URL('./fixtures/recruitee-offer.json', import.meta.url), 'utf8'));

test('recruitee parse: real offer fixture', () => {
  const offer = recruiteeOffer();
  const j = recruitee.parse(offer, { company: 'Brainstack' });
  A.equal(j.id, String(offer.id));
  A.equal(j.title, offer.title);
  A.equal(j.company, 'Brainstack');
  A.equal(j.location, 'Kyiv, Ukraine');
  A.equal(j.date, offer.published_at.slice(0, 10));
  A.equal(j.apply_form, 'external');
  A.equal(j.apply_url, offer.careers_apply_url);
  A.equal(j.url, offer.careers_url);
  A.match(j.description, /^Привіт, ми — Brainstack/);
  A.ok(!/<\/?[a-z]|&nbsp;|&amp;/i.test(j.description));
  A.equal(j.salary_raw, null);
  A.equal(recruitee.parse({ ...offer, hybrid: false, on_site: false, remote: true }, { company: 'B' }).work_format, 'Тільки віддалено');
  A.equal(j.work_format, null);
});

test('recruitee list reads the company subdomain; a recruitee pass stores board Vacancies', async () => {
  const asked = [];
  const get = async (id, url) => { asked.push(url); return { status: 200, html: JSON.stringify({ offers: [recruiteeOffer()] }) }; };
  const items = await recruitee.list('brainstack', { get });
  A.deepEqual(asked, ['https://brainstack.recruitee.com/api/offers/']);
  A.equal(items[0].id, String(recruiteeOffer().id));
  A.deepEqual(parseBoards('Brainstack | recruitee:brainstack'), [{ company: 'Brainstack', boards: [{ platform: 'recruitee', slug: 'brainstack' }] }]);
  const app = new DatabaseSync(':memory:'), raw = new DatabaseSync(':memory:');
  const sent = [];
  await runBoards({
    rows: [{ company: 'Brainstack', boards: [{ platform: 'recruitee', slug: 'brainstack' }] }], app, raw,
    drivers: { recruitee: { ...recruitee, list: async () => items } },
    send: async (t) => { sent.push(t); return { message_id: 1 }; }, edit: async () => {}, log: () => {},
  });
  A.deepEqual({ ...app.prepare('SELECT source, board, company FROM jobs').get() }, { source: 'recruitee', board: 'brainstack', company: 'Brainstack' });
  A.equal(raw.prepare('SELECT count(*) n FROM raw').get().n, 1);
  A.equal(sent.length, 0);
});

const srFixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const srList = () => srFixture('smartrecruiters-list');
const srDetail = () => srFixture('smartrecruiters-posting');

test('smartrecruiters parse: real list entry plus detail fixtures', () => {
  const detail = srDetail();
  const entry = srList().content.find((p) => p.id === detail.id);
  const j = smartrecruiters.parse({ ...entry, detail }, { company: 'Playtech' });
  A.equal(j.id, detail.id);
  A.equal(j.title, 'Composer / Sound Designer');
  A.equal(j.company, 'Playtech');
  A.equal(j.date, '2026-10-15');
  A.equal(j.location, 'Sofia, Bulgaria (Remote)');
  A.equal(j.work_format, 'Тільки віддалено');
  A.equal(j.url, detail.postingUrl);
  A.equal(j.apply_url, detail.applyUrl);
  A.ok(j.description.length > 200);
  A.ok(!/<\/?[a-z]|&nbsp;|&amp;/i.test(j.description));
  const hybrid = srList().content.find((p) => p.location.hybrid);
  A.match(smartrecruiters.parse(hybrid, { company: 'Playtech' }).location, /\(Hybrid\)$/);
});

test('smartrecruiters list pages through totalFound', async () => {
  const asked = [];
  const entry = srList().content[0];
  const get = async (id, url) => {
    asked.push(url);
    const offset = +new URL(url).searchParams.get('offset');
    return { status: 200, html: JSON.stringify({ totalFound: 150, content: Array.from({ length: offset ? 50 : 100 }, (_, i) => ({ ...entry, id: String(offset + i) })) }) };
  };
  const items = await smartrecruiters.list('playtech', { get });
  A.equal(items.length, 150);
  A.equal(asked.length, 2);
  A.match(asked[1], /offset=100/);
});

test('smartrecruiters pass: details only for new Vacancies, none on a repeat pass', async () => {
  const entries = srList().content;
  const detail = srDetail();
  const app = new DatabaseSync(':memory:'), raw = new DatabaseSync(':memory:');
  const asked = [];
  let listed = entries.slice(0, 1);
  const drivers = { smartrecruiters: {
    ...smartrecruiters,
    list: async () => listed.map((posting) => ({ id: posting.id, url: `https://x/${posting.id}`, posting })),
    detail: async (slug, { id }) => { asked.push(id); return { ...detail, id }; },
  } };
  const rows = [{ company: 'Playtech', boards: [{ platform: 'smartrecruiters', slug: 'playtech' }] }];
  const run = () => runBoards({ rows, app, raw, drivers, send: async () => ({ message_id: 1 }), edit: async () => {}, log: () => {} });
  await run();
  A.equal(asked.length, 1);
  listed = entries;
  await run(); await run();
  A.equal(asked.length, entries.length);
  A.deepEqual(new Set(asked).size, entries.length);
  const stored = app.prepare('SELECT count(*) n FROM jobs WHERE source = ? AND length(description) > 200').get('smartrecruiters');
  A.equal(stored.n, entries.length);
  A.deepEqual(parseBoards('Playtech | smartrecruiters:playtech')[0].boards, [{ platform: 'smartrecruiters', slug: 'playtech' }]);
});

test('smartrecruiters pass: a changed list entry re-requests its detail and makes a Revision', async () => {
  const [entry] = srList().content;
  const detail = srDetail();
  const app = new DatabaseSync(':memory:'), raw = new DatabaseSync(':memory:');
  const asked = [];
  let title = entry.name;
  const drivers = { smartrecruiters: {
    ...smartrecruiters,
    list: async () => [{ id: entry.id, url: 'https://x', posting: { ...entry, name: title } }],
    detail: async () => { asked.push(1); return detail; },
  } };
  const rows = [{ company: 'Playtech', boards: [{ platform: 'smartrecruiters', slug: 'playtech' }] }];
  const run = () => runBoards({ rows, app, raw, drivers, send: async () => ({ message_id: 1 }), edit: async () => {}, log: () => {} });
  await run(); await run();
  A.equal(asked.length, 1);
  title = 'Renamed role';
  await run();
  A.equal(asked.length, 2);
  A.equal(raw.prepare('SELECT count(*) n FROM raw').get().n, 2);
  A.equal(app.prepare('SELECT title t FROM jobs').get().t, 'Renamed role');
});

const wdList = () => srFixture('workday-list');
const wdDetail = () => srFixture('workday-posting');
const WD_SLUG = 'lnw.wd5/SciPlayExternalCareersSite';
const wdGet = (asked) => async (id, url, init) => {
  asked.push({ url, init });
  const offset = init?.body ? JSON.parse(init.body).offset : null;
  if (offset === null) return { status: 200, html: JSON.stringify(wdDetail()) };
  const all = wdList().jobPostings;
  return { status: 200, html: JSON.stringify({ total: offset ? 0 : all.length, jobPostings: all.slice(offset, offset + 20) }) };
};

test('workday list: POSTs pages up to total, ids carry the tenant host', async () => {
  const asked = [];
  const items = await workday.list(WD_SLUG, { get: wdGet(asked) });
  A.equal(items.length, wdList().jobPostings.length);
  A.equal(asked[0].init.method, 'POST');
  A.equal(asked[0].url, 'https://lnw.wd5.myworkdayjobs.com/wday/cxs/lnw/SciPlayExternalCareersSite/jobs');
  A.equal(asked.length, Math.ceil(items.length / 20));
  const kiev = items.find((i) => i.id === 'lnw.wd5:R322833');
  A.ok(kiev);
  A.equal(kiev.url, 'https://lnw.wd5.myworkdayjobs.com/SciPlayExternalCareersSite/job/Kiev-Ukraine/Senior-Unity-Developer_R322833');
  A.equal(new Set(items.map((i) => i.id)).size, items.length);
  A.ok(!('postedOn' in kiev.posting));
});

test('workday parse: real list entry plus detail fixtures', () => {
  const info = wdDetail().jobPostingInfo;
  const entry = wdList().jobPostings.find((p) => p.externalPath.endsWith(info.jobPostingId));
  const j = workday.parse({ ...entry, detail: info }, { company: 'SciPlay' });
  A.equal(j.title, 'Senior Unity Developer');
  A.equal(j.company, 'SciPlay');
  A.equal(j.date, '2026-09-23');
  A.equal(j.location, 'Kiev, Ukraine (Hybrid)');
  A.equal(j.url, info.externalUrl);
  A.equal(j.apply_form, 'external');
  A.equal(j.apply_url, info.externalUrl);
  A.match(j.description, /^SciPlay is a leading developer/);
  A.ok(!/<\/?[a-z]|&nbsp;|&amp;/i.test(j.description));
  A.ok(accessibleFromUkraine(j));
});

test('workday pass: details only for new Vacancies, saved with description', async () => {
  const entries = wdList().jobPostings.slice(0, 3);
  const info = wdDetail().jobPostingInfo;
  const app = new DatabaseSync(':memory:'), raw = new DatabaseSync(':memory:');
  const asked = [];
  const drivers = { workday: {
    ...workday,
    list: async (slug) => entries.map(({ postedOn: _, ...posting }) => ({ id: `lnw.wd5:${posting.externalPath.split('_').pop()}`, url: `https://x${posting.externalPath}`, posting })),
    detail: async (slug, { id }) => { asked.push(id); return info; },
  } };
  const rows = parseBoards(`SciPlay | workday:${WD_SLUG}`);
  const run = () => runBoards({ rows, app, raw, drivers, send: async () => ({ message_id: 1 }), edit: async () => {}, log: () => {} });
  await run(); await run();
  A.equal(asked.length, 3);
  A.equal(app.prepare("SELECT count(*) n FROM jobs WHERE source = 'workday' AND length(description) > 200 AND id LIKE 'lnw.wd5:R%'").get().n, 3);
  A.equal(raw.prepare('SELECT count(*) n FROM raw').get().n, 3);
});

const teamtailorFeed = () => readFileSync(new URL('./fixtures/teamtailor-feed.rss', import.meta.url), 'utf8');

test('teamtailor parse: real RSS feed fixture', () => {
  const [posting] = teamtailor.parseFeed(teamtailorFeed());
  const j = teamtailor.parse(posting, { company: 'Itera' });
  A.equal(j.id, '44df18a4-e06d-48af-b115-daac6584df06');
  A.equal(j.title, 'Senior Test Automation Engineer');
  A.equal(j.company, 'Itera');
  A.equal(j.url, 'https://careers-ua.itera.com/jobs/8341390-senior-test-automation-engineer');
  A.equal(j.apply_url, j.url);
  A.equal(j.location, "Kyiv, Ukraine; L'viv, Ukraine");
  A.equal(j.date, '2026-09-08');
  A.match(j.description, /^Founded in 1998, Itera/);
  A.ok(!/<\/?[a-z]|&nbsp;|&amp;|&lt;/i.test(j.description));
  A.equal(j.work_format, null);
  A.equal(teamtailor.parse({ ...posting, remoteStatus: 'fully' }, { company: 'I' }).work_format, 'Тільки віддалено');
});

test('teamtailor list pages by offset until nothing new; a teamtailor pass stores board Vacancies', async () => {
  const asked = [];
  const get = async (id, url) => { asked.push(url); return { status: 200, html: teamtailorFeed() }; };
  const items = await teamtailor.list('careers-ua.itera.com', { get });
  A.deepEqual(asked, ['https://careers-ua.itera.com/jobs.rss', 'https://careers-ua.itera.com/jobs.rss?offset=2']);
  A.equal(items.length, 2);
  A.deepEqual(parseBoards('Itera | teamtailor:careers-ua.itera.com'), [{ company: 'Itera', boards: [{ platform: 'teamtailor', slug: 'careers-ua.itera.com' }] }]);
  const app = new DatabaseSync(':memory:'), raw = new DatabaseSync(':memory:');
  await runBoards({
    rows: [{ company: 'Itera', boards: [{ platform: 'teamtailor', slug: 'careers-ua.itera.com' }] }], app, raw,
    drivers: { teamtailor: { ...teamtailor, list: async () => items } },
    send: async () => ({ message_id: 1 }), edit: async () => {}, log: () => {},
  });
  A.deepEqual(app.prepare('SELECT DISTINCT source, board, company FROM jobs').all().map((r) => ({ ...r })), [{ source: 'teamtailor', board: 'careers-ua.itera.com', company: 'Itera' }]);
  A.equal(raw.prepare('SELECT count(*) n FROM raw').get().n, 2);
});
