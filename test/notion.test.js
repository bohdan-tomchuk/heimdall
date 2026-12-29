import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { initDb } from '../src/sources/live.js';
import { pushCards, settleUndecided } from '../src/applications/notion.js';
import { JOURNAL_DDL } from '../src/correspondence/journal.js';
import { trackMessage } from '../src/chat/chat.js';
import { apply } from '../src/applications/applications.js';

function setup() {
  const app = new DatabaseSync(':memory:');
  initDb(app, new DatabaseSync(':memory:'));
  const job = (id, title) => app.prepare("INSERT INTO jobs (source, id, title, company, url, date) VALUES ('djinni', ?, ?, 'Acme', ?, '2026-10-20')").run(id, title, `https://djinni.co/jobs/${id}/`);
  job(1, 'Fullstack'); job(2, 'Silent');
  app.exec("INSERT INTO cards VALUES ('djinni', 1, 101), ('djinni', 2, 0)");
  const calls = [];
  const notion = async (method, path, body) => { calls.push({ method, path, body }); return { id: 'page-1' }; };
  return { app, calls, push: () => pushCards(app, notion, 'ds-1') };
}

test('backfills real Cards only, then pushes nothing until something changes', async () => {
  const t = setup();
  A.deepEqual(await t.push(), { created: 1, updated: 0, failed: 0 });
  A.equal(t.calls[0].body.parent.data_source_id, 'ds-1');
  A.equal(t.calls[0].body.properties.Status.select.name, 'Нова');
  A.equal(t.calls[0].body.properties.Name.title[0].text.content, 'Fullstack');
  A.deepEqual(await t.push(), { created: 0, updated: 0, failed: 0 });
});

test('Status is set only when the bot-side status changes, so hand-set stages survive field updates', async () => {
  const t = setup();
  await t.push();
  apply(t.app, { source: 'djinni', id: 1 }, 'final text');
  await t.push();
  A.equal(t.calls[1].method, 'PATCH');
  A.equal(t.calls[1].path, 'pages/page-1');
  A.equal(t.calls[1].body.properties.Status.select.name, 'Подано');
  A.equal(t.calls[1].body.properties.Draft.rich_text[0].text.content, 'final text');
  t.app.exec("UPDATE jobs SET title = 'Fullstack (edited)'");
  await t.push();
  A.equal(t.calls[2].body.properties.Status, undefined);
});

test('a failed request leaves the row for the next pass', async () => {
  const t = setup();
  const s = await pushCards(t.app, async () => { throw new Error('notion 429'); }, 'ds-1');
  A.deepEqual(s, { created: 0, updated: 0, failed: 1, error: 'notion 429' });
  A.deepEqual(await t.push(), { created: 1, updated: 0, failed: 0 });
});

test('settleUndecided: a Card gone from the chat becomes a skip, or an Application when mail came; chat and hand-set Status stay', async () => {
  const app = new DatabaseSync(':memory:');
  initDb(app, new DatabaseSync(':memory:'));
  app.exec(JOURNAL_DDL);
  const inNotion = { p1: 'Нова', p2: 'Нова', p3: 'Нова', p4: 'Подано' }, calls = [];
  const notion = async (method, path, body) => {
    const page = path.split('/')[1];
    calls.push(`${method} ${page}`);
    if (body?.properties.Status) inNotion[page] = body.properties.Status.select.name;
    return { id: page, properties: { Status: { select: { name: inNotion[page] } } } };
  };
  for (const id of [1, 2, 3, 4]) {
    app.prepare("INSERT INTO jobs (source, id, title, company) VALUES ('djinni', ?, 'T', 'Acme')").run(id);
    app.prepare("INSERT INTO cards VALUES ('djinni', ?, ?)").run(id, 100 + id);
    await pushCards(app, async () => ({ id: `p${id}` }), 'ds');
  }
  app.exec("INSERT INTO messages (channel, ext_id, direction, event, confidence, card_source, card_id, sent_at) VALUES ('gmail', 'm', 'in', 'auto_reply', 'high', 'djinni', 2, '2026-12-11T12:00:00Z')");
  trackMessage(app, 103, 'djinni:3'); // still in the chat
  A.deepEqual(await settleUndecided(app, notion), { skipped: 1, applied: 1, manual: 1, failed: 0 });
  await pushCards(app, notion, 'ds');
  A.deepEqual(inNotion, { p1: 'Відхилено', p2: 'Подано', p3: 'Нова', p4: 'Подано' });
  A.equal(app.prepare('SELECT reason FROM dismissals').get().reason, 'без рішення');
  A.equal(app.prepare('SELECT created_at FROM applications').get().created_at, '2026-12-11T12:00:00Z'); // the 14-day clock runs from the mail
  calls.length = 0;
  await settleUndecided(app, notion);
  A.deepEqual(calls, []); // settled Cards are never read again
});
