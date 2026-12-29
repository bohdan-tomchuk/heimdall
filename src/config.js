// Every setting the entry points take from the environment, as one plain object. Pure: no I/O. An empty string counts as unset
// (.env.example ships empty values). Imports nothing from the project: llm.js imports from here.
export const DEFAULT_CMD = 'gemini -p "" --output-format json';
// Kept out of the LLM CLI's environment (llm.js).
export const SECRET_ENV = ['TELEGRAM_BOT_TOKEN', 'OWNER_CHAT_ID', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'NOTION_TOKEN', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN', 'DJINNI_EMAIL', 'DJINNI_PASSWORD', 'SERPER_API_KEY', 'BRAVE_API_KEY'];

export function readConfig(env = process.env) {
  const llm = (cmd) => cmd || env.LLM_CMD || DEFAULT_CMD;
  return {
    appDb: env.APP_DB || 'app.db',
    rawDb: env.RAW_DB || 'raw.db',
    cvFile: env.CV_FILE || 'cv/cv.json',
    profileFile: env.PROFILE_FILE || 'profile.json',
    agencyList: env.AGENCY_LIST || 'lists/agencies.txt',
    boardsList: env.BOARDS_LIST || 'lists/boards.txt',
    noOutreachList: env.NO_OUTREACH_LIST || 'lists/no-outreach.txt',
    silent: env.SILENT === '1',
    sources: (env.SOURCE || 'djinni,dou').split(','),
    rate: +(env.RATE || 1),
    extractPerPass: +(env.EXTRACT_PER_PASS || 20),
    mailBackfillDays: +(env.MAIL_BACKFILL_DAYS || 30),
    ignoreDays: +(env.IGNORE_DAYS || 14),
    outreachDaily: +(env.OUTREACH_DAILY || 10),
    llm: { default: llm(), extract: llm(env.LLM_CMD_EXTRACT), mail: llm(env.LLM_CMD_MAIL), recruiter: llm(env.LLM_CMD_RECRUITER) },
    telegram: { token: env.TELEGRAM_BOT_TOKEN || undefined, owner: env.OWNER_CHAT_ID || undefined },
    notion: {
      token: env.NOTION_TOKEN || undefined,
      cards: env.NOTION_DATA_SOURCE_ID || undefined,
      messages: env.NOTION_MESSAGES_DS_ID || undefined,
      outreach: env.NOTION_OUTREACH_DS_ID || undefined,
    },
    gmail: { clientId: env.GMAIL_CLIENT_ID || undefined, clientSecret: env.GMAIL_CLIENT_SECRET || undefined, refreshToken: env.GMAIL_REFRESH_TOKEN || undefined },
    djinni: { email: env.DJINNI_EMAIL || undefined, password: env.DJINNI_PASSWORD || undefined },
  };
}
