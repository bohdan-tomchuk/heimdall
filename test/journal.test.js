import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { initDb } from '../src/sources/live.js';
import { JOURNAL_DDL, ingest } from '../src/correspondence/journal.js';
import { toMessage } from '../src/correspondence/gmail.js';
import { runMailPass } from '../src/correspondence/mail.js';
import { pushCards, pushMessages } from '../src/applications/notion.js';

const answer = (o) => async () => JSON.stringify(o);
const related = (company, event = 'info') => answer({ job_related: true, company, event, confidence: 'high' });
const msg = (id, extra = {}) => ({ channel: 'gmail', id, threadId: `t${id}`, direction: 'in', counterpart: 'Anna <anna@acme.com>', subject: 'Hi', body: 'text', sentAt: '2026-10-20T10:00:00.000Z', link: 'https://mail/x', ...extra });

function setup() {
  const app = new DatabaseSync(':memory:');
  initDb(app, new DatabaseSync(':memory:'));
  app.exec(JOURNAL_DDL);
  app.prepare("INSERT INTO jobs (source, id, title, company, url, date) VALUES ('djinni', 1, 'Fullstack', 'Acme Corp', 'u', '2026-10-01')").run();
  app.exec("INSERT INTO cards VALUES ('djinni', 1, 101)");
  return app;
}
const logged = (app) => app.prepare('SELECT * FROM messages').all();

test('not job search -> dropped, nothing stored but the id', async () => {
  const app = setup();
  A.equal(await ingest(app, msg('a'), { llm: answer({ job_related: false, company: null, event: 'other', confidence: 'high' }) }), 'dropped');
  A.equal(logged(app).length, 0);
  A.equal(app.prepare('SELECT COUNT(*) n FROM seen').get().n, 1);
});

test('the same Message twice -> one row, second call skips the classifier', async () => {
  const app = setup();
  await ingest(app, msg('a'), { llm: related('Acme') });
  A.equal(await ingest(app, msg('a'), { llm: async () => { throw new Error('must not be called'); } }), 'duplicate');
  A.equal(logged(app).length, 1);
});

test('employer with a Card -> linked to it, no new Card', async () => {
  const app = setup();
  await ingest(app, msg('a'), { llm: related('Acme Corp', 'interview') });
  const [m] = logged(app);
  A.deepEqual([m.card_source, m.card_id, m.event], ['djinni', 1, 'interview']);
  A.equal(app.prepare("SELECT COUNT(*) n FROM jobs WHERE source = 'mail'").get().n, 0);
});

test('company name variants («Acme» vs «Acme AI Studio») still reach the existing Card; an unrelated «Global» name does not', async () => {
  const app = setup();
  app.prepare("UPDATE jobs SET company = 'NineTwoThree Studio'").run();
  await ingest(app, msg('a'), { llm: related('NineTwoThree AI Studio') });
  A.equal(logged(app)[0].card_source, 'djinni');
  await ingest(app, msg('b', { counterpart: 'x@other.io' }), { llm: related('Global Logic') });
  A.equal(logged(app)[1].card_source, null);
});

test('a reply in a linked thread keeps the Card, even when the classifier finds no company', async () => {
  const app = setup();
  await ingest(app, msg('a', { threadId: 'T' }), { llm: related('Acme') });
  await ingest(app, msg('b', { threadId: 'T', direction: 'out', counterpart: 'x@y.org' }), { llm: related(null) });
  A.deepEqual(logged(app).map((m) => `${m.card_source}/${m.card_id}`), ['djinni/1', 'djinni/1']);
});

test('job mail of an unknown employer is logged without a Card; no Card is invented', async () => {
  const app = setup();
  await ingest(app, msg('a', { threadId: 'T', counterpart: 'Bob <bob@newco.io>' }), { llm: related('NewCo') });
  await ingest(app, msg('b', { threadId: 'T', direction: 'out' }), { llm: related(null) });
  A.deepEqual(logged(app).map((m) => m.card_source), [null, null]);
  A.equal(app.prepare('SELECT COUNT(*) n FROM jobs').get().n, 1);
});

test('an unusable classifier answer throws and the Message is not marked seen (retried next pass)', async () => {
  const app = setup();
  await A.rejects(ingest(app, msg('a'), { llm: async () => 'sorry' }), /invalid JSON/);
  A.equal(app.prepare('SELECT COUNT(*) n FROM seen').get().n, 0);
});

test('Gmail message -> Journal Message; promotions are skipped, sent mail counts as outgoing', () => {
  const g = (labelIds, headers) => ({ id: 'g1', threadId: 'th', internalDate: '1792400000000', labelIds, payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })), mimeType: 'text/plain', body: { data: Buffer.from('Привіт').toString('base64url') } } });
  A.equal(toMessage(g(['INBOX', 'CATEGORY_PROMOTIONS'], {})), null);
  A.equal(toMessage(g(['INBOX'], { From: 'news@x.com', 'List-Unsubscribe': '<mailto:u@x.com>' })), null);
  const out = toMessage(g(['SENT'], { To: 'hr@acme.com', From: 'me@gmail.com', Subject: 'Re: Role' }));
  A.deepEqual([out.direction, out.counterpart, out.subject, out.body], ['out', 'hr@acme.com', 'Re: Role', 'Привіт']);
});

test('mail pass: failure stops at the failed Message and keeps order; next pass retries it', async () => {
  const app = setup();
  const raw = { 1: 1792400000000, 2: 1792400001000 };
  const gmail = { listSince: async () => ['1', '2'], get: async (id) => ({ id, threadId: `t${id}`, internalDate: String(raw[id]), labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: 'a@acme.com' }, { name: 'Subject', value: `s${id}` }], mimeType: 'text/plain', body: { data: Buffer.from('x').toString('base64url') } } }) };
  let calls = 0;
  const flaky = async () => { if (++calls === 1) throw new Error('boom'); return JSON.stringify({ job_related: true, company: 'Acme', event: 'info', confidence: 'high' }); };
  const first = await runMailPass({ app, gmail, llm: flaky });
  A.equal(first.failed, 1);
  A.equal(logged(app).length, 0);
  const second = await runMailPass({ app, gmail, llm: flaky });
  A.deepEqual([second.logged, second.failed], [2, 0]);
});

test('Notion: Messages wait for their Card page, are created once; a Message without a Card goes with an empty relation', async () => {
  const app = setup();
  await ingest(app, msg('a'), { llm: related('Acme') });
  const calls = [];
  const notion = async (method, path, body) => { calls.push({ method, path, body }); return { id: `page-${calls.length}` }; };
  A.deepEqual(await pushMessages(app, notion, 'msg-ds'), { created: 0, failed: 0 }); // Card not pushed yet
  await pushCards(app, notion, 'card-ds');
  A.deepEqual(await pushMessages(app, notion, 'msg-ds'), { created: 1, failed: 0 });
  const last = calls.at(-1).body;
  A.equal(last.parent.data_source_id, 'msg-ds');
  A.equal(last.properties['Картка'].relation[0].id, 'page-1');
  A.equal(last.properties.Direction.select.name, 'Вхідне');
  A.deepEqual(await pushMessages(app, notion, 'msg-ds'), { created: 0, failed: 0 });
  await ingest(app, msg('z', { threadId: 'Z', counterpart: 'a@b.io' }), { llm: related('Unknown Co') });
  A.deepEqual(await pushMessages(app, notion, 'msg-ds'), { created: 1, failed: 0 });
  A.deepEqual(calls.at(-1).body.properties['Картка'].relation, []);
});
