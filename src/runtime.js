// Config -> ready-to-use things, shared by the entry points in bin/.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { runCli } from './card/llm.js';
import { sendMessage, editMessageText, editMessageReplyMarkup, deleteMessage, answerCallbackQuery, getUpdates } from './chat/telegram.js';
import { notionClient } from './applications/notion.js';
import { HEADERS } from './sources/net.js';

export const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);

export function fail(message) {
  console.error(message);
  process.exit(1);
}

export function openDb(path, { readOnly = false } = {}) {
  const db = new DatabaseSync(path, { readOnly });
  if (!readOnly) db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000');
  return db;
}

export function readCv({ cvFile }) {
  try { return readFileSync(cvFile, 'utf8'); } catch { return fail(`CV not found at ${cvFile} (set CV_FILE; the CV stays outside git)`); }
}

export function llmFor({ llm }, task) {
  const cmd = llm[task];
  return { run: (prompt) => runCli(cmd, prompt), model: cmd };
}

// -> null without a bot token or an owner chat.
export function telegramClient({ telegram: { token, owner } }) {
  if (!token || !owner) return null;
  return {
    send: (text, extra) => sendMessage(token, owner, text, extra),
    edit: (messageId, text, extra) => editMessageText(token, owner, messageId, text, extra),
    setMarkup: (messageId, extra) => editMessageReplyMarkup(token, owner, messageId, extra),
    remove: (messageId) => deleteMessage(token, owner, messageId),
    answer: (callbackId) => answerCallbackQuery(token, callbackId),
    getUpdates: (offset) => getUpdates(token, offset),
  };
}

// -> a Notion client when the token and every named data source id (keys of config.notion) are set, else null.
export function notionFor({ notion }, ...ids) {
  return notion.token && ids.every((id) => notion[id]) ? notionClient(notion.token) : null;
}

export async function fetchText(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}
