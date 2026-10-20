// Owner actions under a Card: ✅ creates an Application (stage «подано») holding the latest Draft as its final text (the Owner most likely
// sent it as is); a forwarded final text replaces it. Final texts are style samples.
// 🙈 stores a dismissal with an optional reason.
export const APPLICATION_DDL = `CREATE TABLE IF NOT EXISTS applications (
  source TEXT NOT NULL, id INTEGER NOT NULL, stage TEXT NOT NULL, final_text TEXT, created_at TEXT NOT NULL, PRIMARY KEY (source, id));
CREATE TABLE IF NOT EXISTS final_prompts (message_id INTEGER PRIMARY KEY, source TEXT NOT NULL, id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS dismissals (
  source TEXT NOT NULL, id INTEGER NOT NULL, reason TEXT, created_at TEXT NOT NULL, PRIMARY KEY (source, id))`;

export const REASONS = { stack: 'стек', salary: 'зарплата', agency: 'агенція', dup: 'дубль', company: 'компанія', other: 'інше' };

// -> true when the Application was created now, false when it already existed.
export function apply(app, { source, id }, draft = null) {
  return app.prepare("INSERT OR IGNORE INTO applications VALUES (?, ?, 'подано', ?, ?)").run(source, id, draft, new Date().toISOString()).changes > 0;
}

export const rememberFinalPrompt = (app, messageId, { source, id }) =>
  app.prepare('INSERT OR REPLACE INTO final_prompts VALUES (?, ?, ?)').run(messageId, source, id);

// A reply to the «send the final text» prompt -> the Vacancy key, or null.
export const finalPromptOf = (app, messageId) => app.prepare('SELECT source, id FROM final_prompts WHERE message_id = ?').get(messageId) ?? null;

export const saveFinalText = (app, { source, id }, text) =>
  app.prepare('UPDATE applications SET final_text = ? WHERE source = ? AND id = ?').run(text, source, id).changes > 0;

// The first press records the dismissal without a reason; picking a reason fills it in.
export function dismiss(app, { source, id }, reason = null) {
  app.prepare('INSERT OR IGNORE INTO dismissals VALUES (?, ?, NULL, ?)').run(source, id, new Date().toISOString());
  if (reason) app.prepare('UPDATE dismissals SET reason = ? WHERE source = ? AND id = ?').run(reason, source, id);
}

// Final texts the Owner really sent, newest first: few-shot style samples for the Draft prompt.
export function styleSamples(app, limit = 3) {
  return app.prepare("SELECT final_text FROM applications WHERE final_text IS NOT NULL AND final_text != '' ORDER BY created_at DESC LIMIT ?")
    .all(limit).map((r) => r.final_text);
}
