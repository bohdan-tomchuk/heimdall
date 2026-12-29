import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { createFetcher } from '../src/sources/net.js';

const drv = { isBanned: (html) => html.includes('challenge'), isJob: () => true, isPermanentMiss: () => false };
const serve = (status, body) => { globalThis.fetch = async () => new Response(body, { status }); };

test('giveUpAfter: a ban returns at once instead of polling for 30 minutes', async () => {
  serve(403, 'challenge');
  const net = createFetcher(drv, { maxRate: 100, log: () => {}, giveUpAfter: 60_000 });
  const t = Date.now();
  A.equal((await net.get('a', 'https://x/a')).status, 403);
  A.equal((await net.get('b', 'https://x/b')).status, 0); // the ban pause holds the next request too
  A.ok(Date.now() - t < 2000);
});

test('giveUpAfter: a rate limit backs off, then gives up with its status', async () => {
  serve(429, 'slow down');
  const net = createFetcher(drv, { maxRate: 100, log: () => {}, giveUpAfter: 30_000 });
  A.equal((await net.get('a', 'https://x/a')).status, 429); // first pause is 60s, past the deadline
});

test('createFetcher: the driver pace replaces the general rate', () => {
  const drv = { isJob: () => true, isBanned: () => false, isPermanentMiss: () => false };
  A.equal(createFetcher({ ...drv, rate: 0.2 }, { maxRate: 1, log: () => {} }).rate(), 0.2);
  A.equal(createFetcher(drv, { maxRate: 1, log: () => {} }).rate(), 1);
});
