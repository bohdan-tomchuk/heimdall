import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { initDb } from '../src/sources/live.js';
import { JOURNAL_DDL, ingest } from '../src/correspondence/journal.js';
import { kyivToIso, parseInbox, parseThread, threadMessages, readInbox } from '../src/correspondence/djinni_inbox.js';

const fixture = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

test('Kyiv wall time -> UTC, summer and winter offsets', () => {
  A.equal(kyivToIso('21 жов 2026 10:49'), '2026-10-21T07:49:00.000Z'); // EEST, UTC+3
  A.equal(kyivToIso('5 січ 2026 09:00'), '2026-01-05T07:00:00.000Z'); // EET, UTC+2
  A.equal(kyivToIso('nonsense'), null);
});

test('inbox page -> thread ids; thread page -> vacancy, company, messages without the empty system one', () => {
  A.deepEqual(parseInbox(fixture('djinni-inbox.html')), [111, 222]);
  const t = parseThread(fixture('djinni-thread.html'));
  A.deepEqual([t.vacancyId, t.title, t.company], [854361, 'Full-Stack Engineer', 'Acme Corp']);
  A.deepEqual(t.messages.map((m) => [m.id, m.author, m.applied]), [['1', 'Богдан', true], ['2', 'Oleksandr', false]]);
  A.equal(t.messages[0].body, 'Hi, I build Node apps.\n\nHappy to talk.');
});

test('the author of «Ви відгукнулись» is the Owner: his messages are outgoing, the exact Card is attached', () => {
  const { owner, messages } = threadMessages(111, parseThread(fixture('djinni-thread.html')), null);
  A.equal(owner, 'Богдан');
  A.deepEqual(messages.map((m) => m.direction), ['out', 'in']);
  A.deepEqual(messages[1].card, { source: 'djinni', id: 854361 });
  A.equal(messages[1].counterpart, 'Acme Corp · Oleksandr');
});

test('read the inbox end to end: messages land on the exact Card with no company guess, archived thread is read once', async () => {
  const app = new DatabaseSync(':memory:');
  initDb(app, new DatabaseSync(':memory:'));
  app.exec(JOURNAL_DDL);
  app.prepare("INSERT INTO jobs (source, id, title, company, url, date) VALUES ('djinni', 854361, 'Full-Stack', 'Totally Different Name', 'u', '2026-10-21')").run();
  app.exec("INSERT INTO cards VALUES ('djinni', 854361, 101)");
  const asked = [];
  const fetchFn = async (url, init) => {
    const path = new URL(url).pathname + new URL(url).search;
    asked.push(path);
    const ok = (body) => ({ status: 200, text: async () => body, headers: { get: () => null, getSetCookie: () => [] } });
    if (path === '/my/inbox/') return ok(fixture('djinni-inbox.html'));
    if (path === '/my/inbox?bucket=archive') return ok('<div id="inbox_list"><div class="proposal" data-id="333"></div></div>');
    return ok(fixture('djinni-thread.html'));
  };
  app.prepare("INSERT INTO mail_state VALUES ('djinni_cookie', 'sessionid=OK')").run();
  const llm = async () => JSON.stringify({ job_related: true, company: null, event: 'interview', confidence: 'high' });
  const run = () => readInbox({ app, email: 'e', password: 'p', fetchFn, sleep: async () => {}, ingestFn: (m) => ingest(app, m, { llm }) });
  A.deepEqual(await run(), { threads: 3, failed: 0 });
  const rows = app.prepare("SELECT ext_id, direction, card_source, card_id, event FROM messages ORDER BY sent_at").all();
  A.deepEqual(rows.map((r) => [r.ext_id, r.direction, r.card_source, r.card_id]), [['1', 'out', 'djinni', 854361], ['2', 'in', 'djinni', 854361]]);
  asked.length = 0;
  await run();
  A.ok(!asked.includes('/my/inbox/333/'), 'archived thread already read');
});
