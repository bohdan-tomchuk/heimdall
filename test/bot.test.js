import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { handleUpdate, poll, REDRAFT_DDL } from '../bot.js';
import { CARD_DDL, ASSESS_DDL } from '../live.js';
import { JOBS_DDL } from '../store.js';
import { COMPANY_DDL } from '../company.js';
import { cardMarkup } from '../card.js';
import { APPLICATION_DDL, styleSamples } from '../applications.js';

const OWNER = 42;
const DRAFT = 'Привіт! '.padEnd(600, 'x');
function setup() {
  const app = new DatabaseSync(':memory:');
  app.exec([JOBS_DDL, CARD_DDL, ASSESS_DDL, COMPANY_DDL, REDRAFT_DDL, APPLICATION_DDL].join(';'));
  app.prepare("INSERT INTO jobs (source, id, title, description, url) VALUES ('djinni', 7, 'Vue dev', 'Vue and more', 'u')").run();
  app.prepare("INSERT INTO drafts VALUES ('djinni', 7, 500)").run();
  app.prepare("INSERT INTO cards VALUES ('djinni', 7, 400)").run();
  app.prepare("INSERT INTO assessments VALUES ('djinni', 7, 'm', 'assess-v5', 'raw', ?, 't')").run(JSON.stringify({ draft: 'old draft' }));
  const t = { app, sent: [], prompts: [], answered: [], fail: false };
  t.deps = {
    app, owner: OWNER, model: 'test-model', cv: 'CV',
    send: async (text) => { t.sent.push(text); return { message_id: 600 + t.sent.length }; },
    answer: async (id) => { t.answered.push(id); },
    llm: async (p) => { if (t.fail) throw new Error('down'); t.prompts.push(p); return DRAFT; },
  };
  return t;
}
const press = (from = OWNER, chat = OWNER, data = 'rd:djinni:7') => ({ update_id: 1, callback_query: { id: 'cb', from: { id: from }, message: { chat: { id: chat } }, data } });
const reply = (text, to = 500, from = OWNER) => ({ update_id: 2, message: { chat: { id: from }, from: { id: from }, text, reply_to_message: { message_id: to } } });

test('🔁 sends a new Draft as a separate message and stores it with model and prompt version', async () => {
  const t = setup();
  A.equal(await handleUpdate(press(), t.deps), true);
  A.deepEqual(t.answered, ['cb']);
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /Привіт/);
  const row = t.app.prepare('SELECT * FROM redrafts').get();
  A.equal(row.message_id, 601); A.equal(row.model, 'test-model'); A.equal(row.prompt_version, 'redraft-v2'); A.equal(row.comment, null);
  A.equal(t.app.prepare('SELECT count(*) n FROM assessments').get().n, 1);
});

test('a reply to a Draft passes the comment and the previous Draft to the prompt; a reply to a regenerated Draft works too', async () => {
  const t = setup();
  await handleUpdate(reply('коротше, наголоси на Vue'), t.deps);
  A.match(t.prompts[0], /коротше, наголоси на Vue/);
  A.match(t.prompts[0], /old draft/);
  await handleUpdate(reply('ще коротше', 601), t.deps);
  A.equal(t.sent.length, 2);
  A.match(t.prompts[1], /ще коротше/);
  A.equal(t.app.prepare('SELECT comment FROM redrafts WHERE message_id = 602').get().comment, 'ще коротше');
});

test('a reply to the Card (which carries the Draft) regenerates it too', async () => {
  const t = setup();
  A.equal(await handleUpdate(reply('без назв компаній', 400), t.deps), true);
  A.match(t.prompts[0], /без назв компаній/);
  A.match(t.prompts[0], /old draft/);
});

test('updates not from the owner are ignored silently', async () => {
  const t = setup();
  A.equal(await handleUpdate(press(99, 99), t.deps), false);
  A.equal(await handleUpdate(press(99, OWNER), t.deps), false);
  A.equal(await handleUpdate(reply('hi', 500, 99), t.deps), false);
  A.equal(t.sent.length, 0); A.equal(t.answered.length, 0); A.equal(t.prompts.length, 0);
});

test('replies to unknown messages and malformed buttons are ignored', async () => {
  const t = setup();
  A.equal(await handleUpdate(reply('x', 12345), t.deps), false);
  A.equal(await handleUpdate(press(OWNER, OWNER, 'bogus'), t.deps), false);
  A.equal(t.sent.length, 0);
});

test('LLM failure tells the owner and stores nothing', async () => {
  const t = setup(); t.fail = true;
  await handleUpdate(press(), t.deps);
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /Не вдалося/);
  A.equal(t.app.prepare('SELECT count(*) n FROM redrafts').get().n, 0);
});

test('poll confirms offsets and survives handler and fetch errors', async () => {
  const batches = [[{ update_id: 5 }, { update_id: 6 }], 'err', [{ update_id: 9 }]];
  const offsets = [], handled = [], ac = new AbortController();
  await poll({
    signal: ac.signal, log: () => {},
    getUpdates: async (o) => {
      offsets.push(o);
      const b = batches.shift();
      if (!batches.length) ac.abort();
      if (b === 'err') throw new Error('net');
      return b;
    },
    handle: async (u) => { handled.push(u.update_id); if (u.update_id === 5) throw new Error('boom'); },
  });
  A.deepEqual(handled, [5, 6, 9]);
  A.deepEqual(offsets, [0, 7, 7]);
});

test('poll resumes from a saved offset and saves it after each update', async () => {
  const ac = new AbortController(), offsets = [], saved = [];
  await poll({
    signal: ac.signal, log: () => {}, offset: 40, saveOffset: (o) => saved.push(o),
    getUpdates: async (o) => { offsets.push(o); ac.abort(); return [{ update_id: 40 }, { update_id: 41 }]; },
    handle: async () => {},
  });
  A.deepEqual(offsets, [40]);
  A.deepEqual(saved, [41, 42]);
});

test('cardMarkup carries the 🔁 button with the Vacancy key', () => {
  A.equal(cardMarkup('dou', 3).reply_markup.inline_keyboard[0][0].callback_data, 'rd:dou:3');
});

test('✅ creates one Application holding the latest Draft; a forwarded final text replaces it as the style sample', async () => {
  const t = setup();
  await handleUpdate(press(OWNER, OWNER, 'ap:djinni:7'), t.deps);
  await handleUpdate(press(OWNER, OWNER, 'ap:djinni:7'), t.deps);
  A.equal(t.app.prepare('SELECT count(*) n FROM applications').get().n, 1);
  A.equal(t.app.prepare('SELECT stage FROM applications').get().stage, 'подано');
  A.equal(t.sent.length, 1);
  A.deepEqual(styleSamples(t.app), ['old draft']);
  await handleUpdate(reply('Моя фінальна версія', 601), t.deps);
  A.deepEqual(styleSamples(t.app), ['Моя фінальна версія']);
  await handleUpdate(press(), t.deps);
  A.match(t.prompts.at(-1), /Моя фінальна версія/);
});

test('✅ after a regeneration saves the regenerated Draft', async () => {
  const t = setup();
  await handleUpdate(press(), t.deps);
  await handleUpdate(press(OWNER, OWNER, 'ap:djinni:7'), t.deps);
  A.deepEqual(styleSamples(t.app), [DRAFT]);
});

test('🙈 stores a dismissal, with or without a reason', async () => {
  const t = setup();
  await handleUpdate(press(OWNER, OWNER, 'ni:djinni:7'), t.deps);
  A.equal(t.app.prepare('SELECT reason FROM dismissals').get().reason, null);
  A.equal(t.sent.length, 1);
  await handleUpdate(press(OWNER, OWNER, 'nr:djinni:7:salary'), t.deps);
  A.equal(t.app.prepare('SELECT reason FROM dismissals').get().reason, 'salary');
  A.equal(t.app.prepare('SELECT count(*) n FROM dismissals').get().n, 1);
});

test('✅ and 🙈 ignore everyone but the owner', async () => {
  const t = setup();
  for (const d of ['ap:djinni:7', 'ni:djinni:7']) A.equal(await handleUpdate(press(99, OWNER, d), t.deps), false);
  A.equal(t.app.prepare('SELECT count(*) n FROM applications').get().n + t.app.prepare('SELECT count(*) n FROM dismissals').get().n, 0);
});
