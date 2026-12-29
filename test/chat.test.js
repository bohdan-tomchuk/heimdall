import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { trackMessage, clearThread, sweep } from '../src/chat/chat.js';

const H = 3600e3;
const left = (app) => app.prepare('SELECT message_id FROM chat_messages ORDER BY 1').all().map((r) => r.message_id);

test('sweep takes messages at 47 h, before Telegram stops allowing it; an open alert stays', async () => {
  const app = new DatabaseSync(':memory:'), now = 1000 * H, removed = [];
  trackMessage(app, 1, 'djinni:1', now - 46 * H);
  trackMessage(app, 2, 'djinni:2', now - 47 * H - 1);
  trackMessage(app, 3, 'alert:gmail', now - 90 * H);
  await sweep(app, async (id) => { removed.push(id); return true; }, { now });
  A.deepEqual(removed, [2]);
  A.deepEqual(left(app), [1, 3]);
});

test('clearThread touches only its thread; a network failure is retried by the next sweep, a refusal is not', async () => {
  const app = new DatabaseSync(':memory:');
  trackMessage(app, 1, 'djinni:1'); trackMessage(app, 2, 'djinni:1'); trackMessage(app, 3, 'djinni:11');
  const r = await clearThread(app, 'djinni:1', async (id) => { if (id === 1) throw new Error('net'); return false; }, { extraIds: [9] });
  A.deepEqual(r, { total: 3, refused: [2, 9] });
  A.deepEqual(left(app), [1, 3]);
  await sweep(app, async () => true);
  A.deepEqual(left(app), [3]);
});
