// Channel health: one Telegram message when a channel (gmail, djinni, notion) has failed `threshold` passes in a row, and that message is deleted when it recovers
// (or a recovery message follows, when the alert is too old to delete).
// A single failed pass (a network blip) stays silent; a dead channel never repeats itself.
import { trackMessage, clearThread } from './chat.js';

export const ALERT_DDL = 'CREATE TABLE IF NOT EXISTS alerts (channel TEXT PRIMARY KEY, failures INTEGER NOT NULL, notified INTEGER NOT NULL, error TEXT) WITHOUT ROWID';

// error: message string of a failed pass, or null for a good one. notify(text) -> Promise<{message_id}>, remove(messageId) as in chat.js; their failure never breaks the pass.
export async function record(app, channel, error, notify, remove = async () => false, threshold = 3) {
  app.exec(ALERT_DDL);
  const row = app.prepare('SELECT failures, notified FROM alerts WHERE channel = ?').get(channel) ?? { failures: 0, notified: 0 };
  const say = async (text, thread) => { try { trackMessage(app, (await notify(text))?.message_id, thread); } catch { /* Telegram is down */ } };
  if (!error) {
    if (row.notified) {
      const { total, refused } = await clearThread(app, `alert:${channel}`, remove);
      if (!total || refused.length) await say(`✅ ${channel}: works again`, `recovered:${channel}`);
    }
    app.prepare('DELETE FROM alerts WHERE channel = ?').run(channel);
    return;
  }
  const failures = row.failures + 1;
  const notified = row.notified || (failures >= threshold ? 1 : 0);
  if (notified && !row.notified) await say(`⚠️ ${channel} has failed ${failures} passes in a row: ${error}`, `alert:${channel}`);
  app.prepare('INSERT OR REPLACE INTO alerts VALUES (?, ?, ?, ?)').run(channel, failures, notified, error);
}
