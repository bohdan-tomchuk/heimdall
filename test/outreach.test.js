import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { JOBS_DDL } from '../src/storage/store.js';
import { APPLICATION_DDL } from '../src/applications/applications.js';
import { RECRUITER_DDL } from '../src/outreach/recruiter.js';
import { OUTREACH_DDL, candidates, runOutreach, outreachAction, pushOutreach, remindInvited } from '../src/outreach/outreach.js';
import { handleUpdate } from '../src/chat/bot.js';

const NOW = new Date('2026-12-18T09:00:00Z');

function db() {
  const app = new DatabaseSync(':memory:');
  app.exec(JOBS_DDL + ';' + APPLICATION_DDL + ';' + RECRUITER_DDL + ';' + OUTREACH_DDL);
  app.exec(`CREATE TABLE auto_status (source, id, status); CREATE TABLE messages (card_source, card_id, event)`);
  const job = app.prepare('INSERT INTO jobs (source, id, company, title, date, is_active, closed_at, in_export) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  job.run('djinni', 1, 'Old Co', 'Node dev', '2026-09-01', 1, null, 1);       // Djinni, stale is_active: closed by age -> candidate
  job.run('djinni', 2, 'Open Co', 'Node dev', '2026-12-10', 1, null, 1);      // published within 30 days -> open
  job.run('djinni', 3, 'Open Co', 'React dev', '2026-08-01', 0, null, 1);
  job.run('greenhouse', 4, 'Board Co', 'Node dev', '2026-12-01', 1, null, 1); // board, not closed -> open
  job.run('greenhouse', 5, 'Closed Board', 'Node dev', '2026-12-01', 1, '2026-12-05', 1); // board closed -> candidate
  job.run('djinni', 6, 'Rejector', 'Node dev', '2026-07-01', 0, null, 1);
  job.run('djinni', 7, 'Applied Co', 'Node dev', '2026-07-01', 0, null, 1);
  job.run('djinni', 8, 'Dismissed Co', 'Node dev', '2026-07-01', 0, null, 1); // 🙈 one Vacancy: company still a candidate
  job.run('djinni', 9, 'Blocked Co', 'Node dev', '2026-07-01', 0, null, 1);
  job.run('djinni', 10, 'Python Only', 'Python dev', '2026-07-01', 0, null, 0); // never in the Segment
  app.exec(`INSERT INTO auto_status VALUES ('djinni', 6, 'Відмова');
    INSERT INTO applications VALUES ('djinni', 7, 'подано', NULL, '2026-07-02');
    INSERT INTO dismissals VALUES ('djinni', 8, NULL, '2026-07-02')`);
  return app;
}

test('candidates: closed Segment companies only, minus rejections, applications, block list', () => {
  const got = candidates(db(), { now: NOW, blocked: new Set(['blockedco']) }).map((c) => c.company);
  assert.deepEqual(got, ['Closed Board', 'Old Co', 'Dismissed Co']);
});

test('runOutreach: one message per company with its top recruiter; buttons walk invite -> message; Notion mirrors it', async () => {
  const app = db();
  const sent = [];
  const send = async (text, extra) => { sent.push({ text, extra }); return { message_id: 100 + sent.length }; };
  const search = async () => ({ candidates: ['jane', 'bob'].map((n) => ({ url: `https://www.linkedin.com/in/${n}`, title: `${n} - Recruiter`, snippet: '' })), provider: 'stub' });
  const llm = async (p) => JSON.stringify(p.includes('Closed Board')
    ? { recruiters: [{ name: 'Jane', url: 'https://www.linkedin.com/in/jane', confidence: 'high' }, { name: 'Bob', url: 'https://www.linkedin.com/in/bob' }], outreach: 'Hi Jane', message: 'Thanks for connecting' }
    : { recruiters: [], outreach: '' });
  const r = await runOutreach(app, { daily: 5, blocked: new Set(['blockedco']), send, llm, search, cv: '{}', prompt: '{{company}}', pauseMs: 0, now: NOW });
  assert.deepEqual(r, { tried: 3, found: 1 });
  assert.equal(sent.length, 2); // header + one company
  assert.match(sent[1].text, /Jane[\s\S]*Інші: .*Bob[\s\S]*Hi Jane[\s\S]*Thanks for connecting/);
  assert.deepEqual(app.prepare('SELECT company, state, name, message_id FROM outreach ORDER BY company').all().map((x) => ({ ...x })), [
    { company: 'closedboard', state: 'queued', name: 'Jane', message_id: 102 },
    { company: 'dismissedco', state: 'none', name: null, message_id: null },
    { company: 'oldco', state: 'none', name: null, message_id: null }]);
  assert.equal(candidates(app, { now: NOW, blocked: new Set(['blockedco']) }).length, 0);

  const calls = [];
  const notion = async (method, path, body) => { calls.push({ method, path, status: body.properties.Status.select.name }); return { id: 'pg1' }; };
  assert.deepEqual(await pushOutreach(app, notion, 'ds'), { created: 1, updated: 0, failed: 0 });
  assert.deepEqual(await pushOutreach(app, notion, 'ds'), { created: 0, updated: 0, failed: 0 }); // unchanged -> no request

  const removed = [], resent = [];
  const remove = async (mid) => { removed.push(mid); return true; };
  let mid = 102;
  const press = (data) => handleUpdate({ callback_query: { id: 'x', data, from: { id: 1 }, message: { message_id: mid, chat: { id: 1 } } } },
    { app, owner: 1, answer: async () => {}, setMarkup: async () => {}, remove, syncOutreach: () => pushOutreach(app, notion, 'ds') });
  assert.equal(await press('om:#'), true); // message before the invite: ignored
  assert.equal(await press('oi:#'), true);
  assert.deepEqual(removed, [102, 101]); // the recruiter, then the header of the finished batch
  assert.equal(await press('ox:#'), true); // no longer queued: ignored

  // The next run brings the bare invite back from the stored row; «Ще чекаю» only clears the chat until the run after.
  const remind = async (id) => remindInvited(app, { send: async (text, extra) => { resent.push({ text, extra }); return { message_id: id }; }, remove, now: new Date(Date.now() + 86400_000) });
  assert.equal(await remind(201), 1);
  assert.match(resent[0].text, /Closed Board[\s\S]*Jane[\s\S]*1 дн\. тому[\s\S]*Thanks for connecting/);
  assert.equal(await remind(202), 1);
  assert.ok(removed.includes(201)); // not pressed: replaced, never two at once
  mid = 202;
  assert.equal(await press('ow:#'), true);
  assert.ok(removed.includes(202));
  assert.equal(await remind(203), 1);
  mid = 203;
  assert.equal(await press('om:#'), true);
  const row = app.prepare("SELECT state, invited_at IS NOT NULL inv, messaged_at IS NOT NULL msg FROM outreach WHERE company = 'closedboard'").get();
  assert.deepEqual({ ...row }, { state: 'messaged', inv: 1, msg: 1 });
  assert.ok(removed.includes(203));
  assert.equal(await remind(204), 0); // done: never comes back
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path} ${c.status}`), ['POST pages Черга', 'PATCH pages/pg1 Чекає прийняття', 'PATCH pages/pg1 Повідомлення надіслано']);
  assert.equal(await outreachAction(app, 'n', 999, { setMarkup: async () => {} }), false);
});

test('🗑 drops a recruiter who never accepted: no more reminders, the company is not picked again', async () => {
  const app = db();
  app.exec(`INSERT INTO outreach (company, source, id, state, name, url, message_id, created_at, invited_at)
    VALUES ('oldco', 'djinni', 1, 'invited', 'Jane', 'https://www.linkedin.com/in/jane', 50, '2026-12-01', '2026-12-01T09:00:00Z')`);
  assert.equal(await outreachAction(app, 'd', 50, { setMarkup: async () => {}, remove: async () => true }), true);
  assert.equal(app.prepare("SELECT state FROM outreach WHERE company = 'oldco'").get().state, 'dropped');
  assert.equal(await remindInvited(app, { send: async () => ({ message_id: 51 }), remove: async () => true }), 0);
  assert.ok(!candidates(app, { now: NOW }).some((c) => c.key === 'oldco'));
});

test('runOutreach: stops after 3 failures in a row', async () => {
  const app = db();
  let searches = 0;
  const search = async () => { searches++; return { candidates: [{ url: 'https://www.linkedin.com/in/jane', title: 'Jane', snippet: '' }], provider: 'stub' }; };
  const r = await runOutreach(app, { daily: 5, send: async () => ({}), llm: async () => { throw new Error('model gone'); }, search, cv: '{}', prompt: '{{company}}', pauseMs: 0, now: NOW });
  assert.deepEqual(r, { tried: 3, found: 0 });
});

test('notionBlocked: Employers of Відмова pages across pages of results', async () => {
  const { notionBlocked } = await import('../src/outreach/outreach.js');
  const calls = [];
  const page = (name) => ({ properties: { Employer: { rich_text: [{ plain_text: name }] } } });
  const notion = async (method, path, body) => {
    calls.push(body);
    return body.start_cursor ? { results: [page('Dropbox')], has_more: false } : { results: [page('Intermedia LLC'), page('')], has_more: true, next_cursor: 'c2' };
  };
  assert.deepEqual([...await notionBlocked(notion, 'ds')], ['intermedia', 'dropbox']);
  assert.equal(calls[1].start_cursor, 'c2');
});
