import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { initDb } from '../src/sources/live.js';
import { JOURNAL_DDL } from '../src/correspondence/journal.js';
import { pushCards } from '../src/applications/notion.js';
import { applyStatuses } from '../src/applications/status.js';
import { apply } from '../src/applications/applications.js';

// A fake Notion: pages keep their properties, so a hand edit can be simulated.
function setup() {
  const app = new DatabaseSync(':memory:');
  initDb(app, new DatabaseSync(':memory:'));
  app.exec(JOURNAL_DDL);
  app.prepare("INSERT INTO jobs (source, id, title, company, url, date) VALUES ('djinni', 1, 'Fullstack', 'Acme', 'u', '2026-10-01')").run();
  app.exec("INSERT INTO cards VALUES ('djinni', 1, 101)");
  apply(app, { source: 'djinni', id: 1 }, 'draft');
  const pages = {}, patches = [];
  const notion = async (method, path, body) => {
    if (method === 'POST') { pages.p1 = { ...body.properties }; return { id: 'p1' }; }
    const id = path.split('/')[1];
    if (method === 'PATCH') { patches.push(body.properties); Object.assign(pages[id], body.properties); return {}; }
    return { properties: pages[id] };
  };
  let n = 0;
  const mail = (event, { dir = 'in', conf = 'high', at } = {}) => app.prepare(
    "INSERT INTO messages (channel, ext_id, thread_id, direction, subject, sent_at, card_source, card_id, event, confidence) VALUES ('gmail', ?, 't', ?, 'subj', ?, 'djinni', 1, ?, ?)")
    .run(`m${++n}`, dir, at ?? `2026-10-2${n}T10:00:00Z`, event, conf);
  return { app, pages, patches, notion, mail, status: () => pages.p1.Status.select.name };
}

test('rejection sets Відмова with the reason; the same run again changes nothing', async () => {
  const t = setup();
  await pushCards(t.app, t.notion, 'ds');
  t.mail('rejection');
  A.deepEqual(await applyStatuses(t.app, t.notion), { set: 1, manual: 0, failed: 0 });
  A.equal(t.status(), 'Відмова');
  A.match(t.pages.p1['Auto status'].rich_text[0].text.content, /rejection \(high\)/);
  A.deepEqual(await applyStatuses(t.app, t.notion), { set: 0, manual: 0, failed: 0 });
});

test('interview and test task -> Співбесіди, offer -> Офер; the latest decisive Message wins but a status never steps back', async () => {
  const t = setup();
  await pushCards(t.app, t.notion, 'ds');
  t.mail('test_task');
  await applyStatuses(t.app, t.notion);
  A.equal(t.status(), 'Співбесіди');
  t.mail('offer');
  await applyStatuses(t.app, t.notion);
  A.equal(t.status(), 'Офер');
  t.mail('interview'); // a later scheduling mail must not demote the offer
  await applyStatuses(t.app, t.notion);
  A.equal(t.status(), 'Офер');
});

test('low confidence, outgoing and auto-reply Messages change nothing', async () => {
  const t = setup();
  await pushCards(t.app, t.notion, 'ds');
  t.mail('rejection', { conf: 'low' }); t.mail('offer', { dir: 'out' }); t.mail('auto_reply');
  A.deepEqual(await applyStatuses(t.app, t.notion), { set: 0, manual: 0, failed: 0 });
  A.equal(t.patches.length, 0);
});

test('a hand-set Status is final: the Card is marked manual, later mail and Card pushes leave it alone', async () => {
  const t = setup();
  await pushCards(t.app, t.notion, 'ds');
  t.pages.p1.Status = { select: { name: 'Офер' } }; // the Owner edits in Notion
  t.mail('rejection');
  A.deepEqual(await applyStatuses(t.app, t.notion), { set: 0, manual: 1, failed: 0 });
  A.equal(t.status(), 'Офер');
  t.mail('interview');
  A.deepEqual(await applyStatuses(t.app, t.notion), { set: 0, manual: 0, failed: 0 });
  t.app.exec("UPDATE jobs SET title = 'Edited'");
  await pushCards(t.app, t.notion, 'ds');
  A.equal(t.status(), 'Офер');
});

test('a Card push does not undo an automatic Status', async () => {
  const t = setup();
  await pushCards(t.app, t.notion, 'ds');
  t.mail('interview');
  await applyStatuses(t.app, t.notion);
  t.app.exec("UPDATE jobs SET title = 'Edited'");
  await pushCards(t.app, t.notion, 'ds');
  A.equal(t.status(), 'Співбесіди');
});

test('a parallel pass that already set the same Status is not mistaken for a hand edit', async () => {
  const t = setup();
  await pushCards(t.app, t.notion, 'ds');
  t.mail('rejection');
  t.pages.p1.Status = { select: { name: 'Відмова' } }; // the other pass got there first
  A.deepEqual(await applyStatuses(t.app, t.notion), { set: 0, manual: 0, failed: 0 });
  t.mail('offer');
  A.equal(t.app.prepare('SELECT COUNT(*) n FROM manual_status').get().n, 0);
});

const days = (n) => ({ now: new Date(Date.now() + n * 86400e3) });

test('a person\'s reply -> Контакт; a later info mail does not undo a stage set before it', async () => {
  const t = setup();
  await pushCards(t.app, t.notion, 'ds');
  t.mail('info');
  await applyStatuses(t.app, t.notion);
  A.equal(t.status(), 'Контакт');
  t.mail('interview'); t.mail('info'); // the interview stays the latest stage Message
  await applyStatuses(t.app, t.notion);
  A.equal(t.status(), 'Співбесіди');
});

test('no reply 14 days after the Application -> Ігнор; an auto-reply does not stop the clock; a later reply moves it on', async () => {
  const t = setup();
  await pushCards(t.app, t.notion, 'ds');
  t.mail('auto_reply');
  A.deepEqual(await applyStatuses(t.app, t.notion, days(13)), { set: 0, manual: 0, failed: 0 });
  A.equal(t.status(), 'Подано');
  await applyStatuses(t.app, t.notion, days(14));
  A.equal(t.status(), 'Ігнор');
  A.match(t.pages.p1['Auto status'].rich_text[0].text.content, /no reply 14\+ days/);
  t.mail('info');
  await applyStatuses(t.app, t.notion, days(20));
  A.equal(t.status(), 'Контакт');
});

test('a Card without an Application never becomes Ігнор', async () => {
  const t = setup();
  t.app.exec('DELETE FROM applications');
  await pushCards(t.app, t.notion, 'ds');
  A.deepEqual(await applyStatuses(t.app, t.notion, days(60)), { set: 0, manual: 0, failed: 0 });
  A.equal(t.status(), 'Нова');
});
