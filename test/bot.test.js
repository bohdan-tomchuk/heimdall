import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { handleUpdate, poll, REDRAFT_DDL } from '../src/chat/bot.js';
import { CARD_DDL, ASSESS_DDL } from '../src/sources/live.js';
import { JOBS_DDL } from '../src/storage/store.js';
import { COMPANY_DDL } from '../src/vacancy/company.js';
import { cardMarkup } from '../src/card/card.js';
import { APPLICATION_DDL, styleSamples } from '../src/applications/applications.js';

const OWNER = 42;
const DRAFT = 'Привіт! '.padEnd(600, 'x');
function setup() {
  const app = new DatabaseSync(':memory:');
  app.exec([JOBS_DDL, CARD_DDL, ASSESS_DDL, COMPANY_DDL, REDRAFT_DDL, APPLICATION_DDL].join(';'));
  app.prepare("INSERT INTO jobs (source, id, title, description, url) VALUES ('djinni', 7, 'Vue dev', 'Vue and more', 'u')").run();
  app.prepare("INSERT INTO drafts VALUES ('djinni', 7, 500)").run();
  app.prepare("INSERT INTO cards VALUES ('djinni', 7, 400)").run();
  app.prepare("INSERT INTO assessments VALUES ('djinni', 7, 'm', 'assess-v5', 'raw', ?, 't')").run(JSON.stringify({ real_model: 'product', work_type: [], scope_vs_grade: 'match', exp_inflation: false, chaos_markers: false, missing: [], evidence: {}, draft: 'old draft' }));
  const t = { app, sent: [], edits: [], markups: [], prompts: [], answered: [], removed: [], tooOld: [], fail: false };
  t.deps = {
    app, owner: OWNER, model: 'test-model', cv: 'CV',
    send: async (text) => { t.sent.push(text); return { message_id: 600 + t.sent.length }; },
    edit: async (mid, text, extra) => { t.edits.push({ mid, text, extra }); },
    setMarkup: async (mid, extra) => { t.markups.push({ mid, extra }); },
    remove: async (mid) => { if (t.tooOld.includes(mid)) return false; t.removed.push(mid); return true; },
    lists: {},
    answer: async (id) => { t.answered.push(id); },
    llm: async (p) => { if (t.fail) throw new Error('down'); t.prompts.push(p); return DRAFT; },
  };
  return t;
}
const buttons = (extra) => extra.reply_markup.inline_keyboard[0].map((b) => b.text);
const press = (from = OWNER, chat = OWNER, data = 'rd:djinni:7') => ({ update_id: 1, callback_query: { id: 'cb', from: { id: from }, message: { chat: { id: chat } }, data } });
const reply = (text, to = 500, from = OWNER) => ({ update_id: 2, message: { chat: { id: from }, from: { id: from }, text, message_id: 900, reply_to_message: { message_id: to } } });

test('🔁 edits the Card in place with the new Draft, shows ⏳ meanwhile, and stores the Draft with model and prompt version', async () => {
  const t = setup();
  A.equal(await handleUpdate(press(), t.deps), true);
  A.deepEqual(t.answered, ['cb']);
  A.equal(t.sent.length, 0);
  A.deepEqual(buttons(t.markups[0].extra), ['⏳', '✅ Подав', '⏭ Пропустити']);
  A.equal(t.markups[0].mid, 400);
  A.equal(t.edits.length, 1);
  A.equal(t.edits[0].mid, 400);
  A.match(t.edits[0].text, /Привіт/);
  A.match(t.edits[0].text, /Vue dev/);
  A.deepEqual(buttons(t.edits[0].extra), ['🔁', '✅ Подав', '⏭ Пропустити']);
  const row = t.app.prepare('SELECT * FROM redrafts').get();
  A.equal(row.message_id, 400); A.equal(row.model, 'test-model'); A.equal(row.prompt_version, 'redraft-v3'); A.equal(row.comment, null);
  A.equal(t.app.prepare('SELECT count(*) n FROM assessments').get().n, 1);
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

test('a Card without Assessments gets the regenerated Draft as a separate message', async () => {
  const t = setup();
  t.app.exec('DELETE FROM assessments');
  await handleUpdate(press(), t.deps);
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /Привіт/);
  A.equal(t.edits.length, 0);
  A.equal(t.app.prepare('SELECT message_id FROM redrafts').get().message_id, 601);
});

test('LLM failure tells the owner, restores the button and stores nothing', async () => {
  const t = setup(); t.fail = true;
  await handleUpdate(press(), t.deps);
  A.equal(t.sent.length, 1);
  A.match(t.sent[0], /Не вдалося/);
  A.deepEqual(buttons(t.markups.at(-1).extra), ['🔁', '✅ Подав', '⏭ Пропустити']);
  A.equal(t.edits.length, 0);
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
  A.deepEqual(buttons(cardMarkup('dou', 3, { applied: true, dismissed: true })), ['🔁', '✅ Подано ✔', '⏭ Пропущено ✔']);
});

test('✅ creates one Application holding the latest Draft and clears the Card at once, asking nothing', async () => {
  const t = setup();
  await handleUpdate(press(OWNER, OWNER, 'ap:djinni:7'), t.deps);
  await handleUpdate(press(OWNER, OWNER, 'ap:djinni:7'), t.deps);
  A.equal(t.app.prepare('SELECT count(*) n FROM applications').get().n, 1);
  A.equal(t.app.prepare('SELECT stage FROM applications').get().stage, 'подано');
  A.equal(t.sent.length, 0);
  A.equal(t.removed[0], 400);
  A.deepEqual(styleSamples(t.app), ['old draft']);
});

test('✅ on a Card too old to delete marks its button instead', async () => {
  const t = setup(); t.tooOld = [400];
  await handleUpdate(press(OWNER, OWNER, 'ap:djinni:7'), t.deps);
  A.deepEqual(t.removed, []);
  A.deepEqual(buttons(t.markups.at(-1).extra), ['🔁', '✅ Подано ✔', '⏭ Пропустити']);
});

test('✅ works for a board Vacancy whose id is text (Ashby UUID)', async () => {
  const t = setup();
  const id = '775094bc-d735-4d6f-bc21-3d2e7b1f2ff5';
  t.app.prepare("INSERT INTO jobs (source, id, title, description, url) VALUES ('ashby', ?, 'Full-stack', 'x', 'u')").run(id);
  t.app.prepare("INSERT INTO cards VALUES ('ashby', ?, 410)").run(id);
  A.equal(await handleUpdate(press(OWNER, OWNER, `ap:ashby:${id}`), t.deps), true);
  A.equal(t.app.prepare("SELECT stage FROM applications WHERE source = 'ashby' AND id = ?").get(id).stage, 'подано');
  A.deepEqual(t.removed, [410]);
});

test('✅ after a regeneration saves the regenerated Draft', async () => {
  const t = setup();
  await handleUpdate(press(), t.deps);
  await handleUpdate(press(OWNER, OWNER, 'ap:djinni:7'), t.deps);
  A.deepEqual(styleSamples(t.app), [DRAFT]);
});

test('⏭ stores a dismissal without a reason and clears the Card at once, asking nothing', async () => {
  const t = setup();
  await handleUpdate(press(OWNER, OWNER, 'ni:djinni:7'), t.deps);
  A.deepEqual({ ...t.app.prepare('SELECT count(*) n, max(reason) r FROM dismissals').get() }, { n: 1, r: null });
  A.deepEqual(t.removed, [400]);
  A.equal(t.sent.length, 0);
});

test('a text reply to the Card is a skip with a reason; Card and reply leave the chat', async () => {
  const t = setup();
  A.equal(await handleUpdate(reply('Занадто мала зарплата', 400), t.deps), true);
  A.equal(t.app.prepare('SELECT reason FROM dismissals').get().reason, 'Занадто мала зарплата');
  A.deepEqual(t.removed.sort(), [400, 900]);
  A.equal(t.sent.length + t.prompts.length, 0);
});

test('✅ and ⏭ ignore everyone but the owner', async () => {
  const t = setup();
  for (const d of ['ap:djinni:7', 'ni:djinni:7']) A.equal(await handleUpdate(press(99, OWNER, d), t.deps), false);
  A.equal(t.app.prepare('SELECT count(*) n FROM applications').get().n + t.app.prepare('SELECT count(*) n FROM dismissals').get().n, 0);
});

test('✅ works for a Himalayas Card, whose text id holds slashes', async () => {
  const t = setup();
  const id = 'acme/jobs/senior-dev-1';
  t.app.prepare("INSERT INTO jobs (source, id, title, description, url) VALUES ('himalayas', ?, 'Dev', 'x', 'u')").run(id);
  A.equal(await handleUpdate(press(OWNER, OWNER, `ap:himalayas:${id}`), t.deps), true);
  A.equal(t.app.prepare("SELECT count(*) n FROM applications WHERE source = 'himalayas' AND id = ?").get(id).n, 1);
});

test('a Card whose key is over 64 bytes gets short buttons and is resolved by its message', async () => {
  const t = setup();
  const id = 'acme/jobs/' + 'x'.repeat(60);
  t.app.prepare("INSERT INTO jobs (source, id, title, description, url) VALUES ('himalayas', ?, 'Dev', 'x', 'u')").run(id);
  t.app.prepare("INSERT INTO cards VALUES ('himalayas', ?, 777)").run(id);
  const data = cardMarkup('himalayas', id).reply_markup.inline_keyboard[0][1].callback_data;
  A.equal(data, 'ap:#');
  const u = press(OWNER, OWNER, data); u.callback_query.message.message_id = 777;
  A.equal(await handleUpdate(u, t.deps), true);
  A.equal(t.app.prepare("SELECT count(*) n FROM applications WHERE id = ?").get(id).n, 1);
});
