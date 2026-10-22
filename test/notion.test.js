import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { initDb } from '../live.js';
import { pushCards } from '../notion.js';
import { apply } from '../applications.js';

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
