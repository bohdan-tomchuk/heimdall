// Thin Telegram Bot API client over fetch. Throws on any non-ok reply so the caller leaves the Card unsent.
async function call(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...body }),
    signal: AbortSignal.timeout(30_000),
  });
  const j = await res.json().catch(() => ({}));
  return { res, j };
}

const failure = ({ res, j }) => new Error(`telegram ${res.status}: ${j.description ?? 'no body'}`);

export async function sendMessage(token, chatId, text, extra = {}) {
  const r = await call(token, 'sendMessage', { chat_id: chatId, text, ...extra });
  if (!r.res.ok || !r.j.ok) throw failure(r);
  return r.j.result;
}

// Editing a Card to the text it already has is a no-op, not an error (a crash between edit and state update repeats the edit);
// so is editing a Card already cleared from the chat (chat.js), e.g. a Twin found after the Owner decided.
const EDIT_NOOP = /message is not modified|message to edit not found|MESSAGE_ID_INVALID/;
export async function editMessageText(token, chatId, messageId, text, extra = {}) {
  const r = await call(token, 'editMessageText', { chat_id: chatId, message_id: messageId, text, ...extra });
  if (!r.res.ok || !r.j.ok) {
    if (EDIT_NOOP.test(r.j.description ?? '')) return null;
    throw failure(r);
  }
  return r.j.result;
}

// Swaps only the buttons (the Owner sees a press registered while the LLM works).
export async function editMessageReplyMarkup(token, chatId, messageId, extra) {
  const r = await call(token, 'editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, ...extra });
  if (!r.res.ok || !r.j.ok) {
    if (EDIT_NOOP.test(r.j.description ?? '')) return null;
    throw failure(r);
  }
  return r.j.result;
}

// -> true when the message is gone (now or before), false when Telegram refuses for good (older than 48 h).
export async function deleteMessage(token, chatId, messageId) {
  const r = await call(token, 'deleteMessage', { chat_id: chatId, message_id: messageId });
  if (r.res.ok && r.j.ok) return true;
  if (/message to delete not found/.test(r.j.description ?? '')) return true;
  if (r.res.status === 400) return false;
  throw failure(r);
}

export async function answerCallbackQuery(token, id) {
  await call(token, 'answerCallbackQuery', { callback_query_id: id });
}

// Long poll: the request outlives `timeout` seconds of silence on Telegram's side, so the client timeout is longer.
export async function getUpdates(token, offset, timeout = 30) {
  const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ offset, timeout, allowed_updates: ['message', 'callback_query'] }),
    signal: AbortSignal.timeout((timeout + 15) * 1000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) throw new Error(`telegram ${res.status}: ${j.description ?? 'no body'}`);
  return j.result;
}
