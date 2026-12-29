import { test } from 'node:test';
import A from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readConfig, DEFAULT_CMD, SECRET_ENV } from '../src/config.js';
import { telegramClient, notionFor } from '../src/runtime.js';

const example = [...readFileSync(new URL('../.env.example', import.meta.url), 'utf8').matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]);

test('defaults; an empty string is unset, "0" is not', () => {
  const c = readConfig({});
  A.equal(c.appDb, 'app.db');
  A.deepEqual(c.sources, ['djinni', 'dou']);
  A.deepEqual([c.silent, c.rate, c.extractPerPass, c.mailBackfillDays, c.ignoreDays, c.outreachDaily], [false, 1, 20, 30, 14, 10]);
  A.deepEqual(readConfig(Object.fromEntries(example.map((k) => [k, '']))), c);
  A.equal(readConfig({ OUTREACH_DAILY: '0' }).outreachDaily, 0);
});

test('LLM command: task, then LLM_CMD, then the default', () => {
  A.equal(readConfig({}).llm.mail, DEFAULT_CMD);
  const { llm } = readConfig({ LLM_CMD: 'base', LLM_CMD_MAIL: 'cheap' });
  A.deepEqual(llm, { default: 'base', extract: 'base', mail: 'cheap', recruiter: 'base' });
});

test('.env.example lists exactly the variables that are read', () => {
  const read = new Set();
  readConfig(new Proxy({}, { get: (_, k) => { read.add(k); } }));
  // read by recruiter.js, not by config.js
  A.deepEqual([...example].sort(), [...read, 'SERPER_API_KEY', 'BRAVE_API_KEY', 'SEARXNG_URL'].sort());
});

test('every secret in .env.example is kept from the LLM CLI', () => {
  for (const k of example.filter((k) => /TOKEN|SECRET|PASSWORD|_KEY$/.test(k))) A.ok(SECRET_ENV.includes(k), k);
});

test('clients are null while their settings are incomplete', () => {
  A.equal(telegramClient(readConfig({ TELEGRAM_BOT_TOKEN: 't' })), null);
  A.equal(telegramClient(readConfig({ OWNER_CHAT_ID: '1' })), null);
  A.equal(notionFor(readConfig({ NOTION_DATA_SOURCE_ID: 'd' }), 'cards'), null);
  A.equal(notionFor(readConfig({ NOTION_TOKEN: 't', NOTION_DATA_SOURCE_ID: 'd' }), 'cards', 'messages'), null);
  A.equal(typeof notionFor(readConfig({ NOTION_TOKEN: 't', NOTION_DATA_SOURCE_ID: 'd' }), 'cards'), 'function');
});
