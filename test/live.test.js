import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { runPass } from '../live.js';
import { renderCard } from '../card.js';
import { parseFeed } from '../drivers/djinni.js';

const SEGMENT = { stack_tier: 'high', grade: 'senior', is_active: 1 };
function setup(pages) { // pages: id -> job fields, '404' or 'parked'
  const app = new DatabaseSync(':memory:'), raw = new DatabaseSync(':memory:');
  const sent = [], d = { feed: [], tgFail: false, fetches: 0 };
  const deps = () => ({
    source: 'djinni', app, raw,
    feed: async () => d.feed,
    fetchPage: async (id, url) => {
      d.fetches++;
      const p = pages[id];
      if (p === 'parked') return { status: 503, url };
      return p === '404' ? { status: 404, url } : { status: 200, url, html: JSON.stringify(p) };
    },
    parse: ({ id, url, html }) => ({ id, url, title: `T${id}`, company: 'Acme', salary_min: null, salary_max: null, ...JSON.parse(html) }),
    send: async (t) => { if (d.tgFail) throw new Error('tg down'); sent.push(t); },
  });
  return { app, raw, sent, d, run: () => runPass(deps()) };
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
  A.equal(renderCard(j), '<b>A &lt;b&gt; &amp; B</b>\nX\n$3 000–4 500\nhttps://x/?a=1&amp;b=2');
});

test('djinni feed parse', () => {
  A.deepEqual(parseFeed('<item><link>https://djinni.co/jobs/852094-media-buyer-meta/</link></item><link>http://djinni.co/jobs/</link>'),
    [{ id: 852094, url: 'https://djinni.co/jobs/852094-media-buyer-meta/' }]);
});
