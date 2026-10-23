// Channel health: one Telegram message when a channel (gmail, djinni, notion) has failed `threshold` passes in a row, one when it recovers.
// A single failed pass (a network blip) stays silent; a dead channel never repeats itself.
export const ALERT_DDL = 'CREATE TABLE IF NOT EXISTS alerts (channel TEXT PRIMARY KEY, failures INTEGER NOT NULL, notified INTEGER NOT NULL, error TEXT) WITHOUT ROWID';

// error: message string of a failed pass, or null for a good one. notify(text) -> Promise; its failure never breaks the pass.
export async function record(app, channel, error, notify, threshold = 3) {
  app.exec(ALERT_DDL);
  const row = app.prepare('SELECT failures, notified FROM alerts WHERE channel = ?').get(channel) ?? { failures: 0, notified: 0 };
  const say = (text) => notify(text).catch(() => {});
  if (!error) {
    if (row.notified) await say(`✅ ${channel}: works again`);
    app.prepare('DELETE FROM alerts WHERE channel = ?').run(channel);
    return;
  }
  const failures = row.failures + 1;
  const notified = row.notified || (failures >= threshold ? 1 : 0);
  if (notified && !row.notified) await say(`⚠️ ${channel} has failed ${failures} passes in a row: ${error}`);
  app.prepare('INSERT OR REPLACE INTO alerts VALUES (?, ?, ?, ?)').run(channel, failures, notified, error);
}
