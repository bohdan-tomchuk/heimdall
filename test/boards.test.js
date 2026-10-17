import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseBoards, runBoards } from '../boards.js';
import * as greenhouse from '../drivers/greenhouse.js';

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
