// Owner actions under a Card: ✅ creates an Application (stage «подано») holding the latest Draft as its final text (the Owner most likely
// sent it as is). Final texts are style samples.
// ⏭ stores a dismissal; the Owner's text reply to the Card stores one with a reason.
export const APPLICATION_DDL = `CREATE TABLE IF NOT EXISTS applications (
  source TEXT NOT NULL, id INTEGER NOT NULL, stage TEXT NOT NULL, final_text TEXT, created_at TEXT NOT NULL, PRIMARY KEY (source, id));
CREATE TABLE IF NOT EXISTS dismissals (
  source TEXT NOT NULL, id INTEGER NOT NULL, reason TEXT, created_at TEXT NOT NULL, PRIMARY KEY (source, id))`;

// Regenerated Drafts: one row per Card message (a new one replaces the previous), or per separate message for Drafts sent before the Draft moved into the Card.
export const REDRAFT_DDL = `CREATE TABLE IF NOT EXISTS redrafts (
  source TEXT NOT NULL, id INTEGER NOT NULL, message_id INTEGER NOT NULL PRIMARY KEY,
  draft TEXT NOT NULL, comment TEXT, model TEXT, prompt_version TEXT NOT NULL, raw TEXT, created_at TEXT NOT NULL)`;

// The Draft the Owner most likely sent: the latest regenerated one, else the original.
export function latestDraft(app, { source, id }) {
  const re = app.prepare('SELECT draft FROM redrafts WHERE source = ? AND id = ? ORDER BY created_at DESC LIMIT 1').get(source, id);
  if (re) return re.draft;
  const a = app.prepare('SELECT result FROM assessments WHERE source = ? AND id = ? AND result IS NOT NULL').get(source, id);
  return (a && JSON.parse(a.result).draft) || null;
}

// What the Card's buttons show permanently.
export const cardState = (app, { source, id }) => ({
  applied: !!app.prepare('SELECT 1 FROM applications WHERE source = ? AND id = ?').get(source, id),
  dismissed: !!app.prepare('SELECT 1 FROM dismissals WHERE source = ? AND id = ?').get(source, id),
});

// -> true when the Application was created now, false when it already existed.
export function apply(app, { source, id }, draft = null) {
  return app.prepare("INSERT OR IGNORE INTO applications VALUES (?, ?, 'подано', ?, ?)").run(source, id, draft, new Date().toISOString()).changes > 0;
}

export const dismiss = (app, { source, id }) =>
  app.prepare('INSERT OR IGNORE INTO dismissals VALUES (?, ?, NULL, ?)').run(source, id, new Date().toISOString());

export const saveReason = (app, { source, id }, reason) =>
  app.prepare('UPDATE dismissals SET reason = ? WHERE source = ? AND id = ?').run(reason, source, id);

// Final texts of Applications, newest first: few-shot style samples for the Draft prompt.
export function styleSamples(app, limit = 3) {
  return app.prepare("SELECT final_text FROM applications WHERE final_text IS NOT NULL AND final_text != '' ORDER BY created_at DESC LIMIT ?")
    .all(limit).map((r) => r.final_text);
}
