import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { record } from '../src/chat/alerts.js';

const setup = () => {
  const app = new DatabaseSync(':memory:');
  const sent = [];
  return { app, sent, notify: async (t) => { sent.push(t); }, fail: (t, e = 'boom') => record(t.app, 'djinni', e, t.notify), ok: (t) => record(t.app, 'djinni', null, t.notify) };
};

test('one blip stays silent; the third failure in a row alerts once; later failures stay quiet', async () => {
  const t = setup();
  await t.fail(t); await t.fail(t);
  A.equal(t.sent.length, 0);
  await t.fail(t, 'login failed');
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /djinni.*3 passes.*login failed/);
  await t.fail(t); await t.fail(t);
  A.equal(t.sent.length, 1);
});

test('recovery is announced once only after an alert, and the counter resets', async () => {
  const t = setup();
  await t.fail(t); await t.ok(t); // blip, then fine: nothing said
  A.equal(t.sent.length, 0);
  await t.fail(t); await t.fail(t); await t.fail(t);
  await t.ok(t);
  A.ok(t.sent[0].startsWith('⚠️') && t.sent[1].startsWith('✅'));
  await t.fail(t); await t.fail(t); // counter started from zero again
  A.equal(t.sent.length, 2);
});

test('a failing Telegram never breaks the pass', async () => {
  const t = setup();
  await A.doesNotReject(async () => { for (let i = 0; i < 3; i++) await record(t.app, 'gmail', 'x', async () => { throw new Error('tg down'); }); });
});

test('recovery deletes the alert and says nothing; an alert too old to delete gets the recovery message', async () => {
  for (const gone of [true, false]) {
    const app = new DatabaseSync(':memory:'), sent = [], removed = [];
    const notify = async (x) => { sent.push(x); return { message_id: 10 + sent.length }; };
    const remove = async (id) => { removed.push(id); return gone; };
    for (let i = 0; i < 3; i++) await record(app, 'gmail', 'x', notify, remove);
    await record(app, 'gmail', null, notify, remove);
    A.deepEqual(removed, [11]);
    A.equal(sent.length, gone ? 1 : 2);
  }
});
