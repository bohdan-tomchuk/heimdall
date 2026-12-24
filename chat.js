// The chat holds only what still waits for the Owner. Every message is tracked under a thread; a finished thread is deleted at once,
// an ignored message goes at 47 h (Telegram refuses to delete anything older than 48 h). app.db and Notion keep the data.
// Threads: `<source>:<id>` a Vacancy, `outreach:<company>` a recruiter, `outreach` the batch header, `alert:<channel>` a dead channel (never expires).
export const CHAT_DDL = `CREATE TABLE IF NOT EXISTS chat_messages (
  message_id INTEGER PRIMARY KEY, thread TEXT NOT NULL,
  sent_at INTEGER NOT NULL)  -- epoch ms; 0 = finished, delete now (also what a failed delete is retried by)`;

const MAX_AGE_MS = 47 * 3600e3;

export const vacancyThread = ({ source, id }) => `${source}:${id}`;

export function trackMessage(app, messageId, thread, sentAt = Date.now()) {
  app.exec(CHAT_DDL);
  if (messageId) app.prepare('INSERT OR IGNORE INTO chat_messages VALUES (?, ?, ?)').run(messageId, thread, sentAt);
}

// remove(messageId) -> true when the message is gone, false when Telegram refuses for good; a throw (network) leaves the row due for the next sweep.
async function removeRows(app, rows, remove, log) {
  const refused = [];
  for (const { message_id: mid } of rows) {
    try {
      if (!await remove(mid)) refused.push(mid);
      app.prepare('DELETE FROM chat_messages WHERE message_id = ?').run(mid);
    } catch (e) {
      log(`delete message ${mid} failed, will retry: ${e.message}`);
    }
  }
  return refused;
}

// extraIds: messages of the thread sent before tracking existed. -> { total, refused: ids still visible in the chat }
export async function clearThread(app, thread, remove, { extraIds = [], log = () => {} } = {}) {
  for (const mid of extraIds) trackMessage(app, mid, thread, 0);
  app.exec(CHAT_DDL);
  app.prepare('UPDATE chat_messages SET sent_at = 0 WHERE thread = ?').run(thread);
  const rows = app.prepare('SELECT message_id FROM chat_messages WHERE thread = ?').all(thread);
  return { total: rows.length, refused: await removeRows(app, rows, remove, log) };
}

export async function sweep(app, remove, { now = Date.now(), log = () => {} } = {}) {
  app.exec(CHAT_DDL);
  const rows = app.prepare("SELECT message_id FROM chat_messages WHERE sent_at = 0 OR (sent_at < ? AND thread NOT LIKE 'alert:%')").all(now - MAX_AGE_MS);
  await removeRows(app, rows, remove, log);
}
