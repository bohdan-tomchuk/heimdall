# Heimdall

A self-hosted job market watcher. It polls 22 job sources, picks out the vacancies that match one person's profile, and sends each one to Telegram as a card with facts, an LLM assessment and a draft application. After that it follows the application through email and shows its stage in Notion.

Node.js, SQLite, systemd. One runtime dependency (`cheerio`).

## How it works

```mermaid
flowchart LR
  S["Sources: Djinni, DOU, company boards, job sites"] --> L["Live pass"]
  L --> D[("raw.db / app.db")]
  L <--> A["LLM CLI"]
  L --> C["Telegram card"]
  C --> B["Owner's decision (bot)"]
  B --> D
  D -->|cards| N["Notion"]
  G["Gmail and Djinni inbox"] --> M["Mail pass"]
  M --> J["Correspondence journal"]
  J -->|application status| N
  O["Recruiter search"] --> T["Telegram: owner writes by hand"]
  T --> N
```

| Process | What it does | Schedule |
|---|---|---|
| `bin/live.js` | Polls the sources, stores vacancies, sends cards, updates Notion | every 15 min by day, hourly at night |
| `bin/bot.js` | Handles buttons and replies under the cards: new draft, applied, skip, find a recruiter | always on |
| `bin/mail.js` | Reads Gmail and the Djinni inbox, keeps the journal, sets the application status | every 20 min |
| `bin/outreach.js` | Finds recruiters at companies that recently had a matching vacancy and have none open now | weekdays, 09:00 |
| `bin/report.js` | Markdown report on company boards | manual |
| `bin/track.js` | Queues a card for a vacancy that did not get one | manual |

Applications and LinkedIn invitations are always sent by hand. The system only prepares them.

## Sources

- **Ukrainian job sites:** Djinni, DOU
- **Company boards (ATS):** Ashby, BambooHR, Breezy, Greenhouse, Lever, Oracle Recruiting, PeopleForce, Recruitee, SmartRecruiters, Teamtailor, Workable, Workday
- **Company career sites:** one driver for sites with their own JSON and for server-rendered pages, where an LLM extracts the fields
- **International job sites:** Himalayas, Jobgether, LinkedIn, No Fluff Jobs, Remotive, We Work Remotely, Wellfound

`history/` holds a separate one-off collector for Djinni and DOU postings back to January 2024 (about 235,000 vacancies), used for market analytics.

## Engineering decisions

- **Interrupted passes resume.** Every vacancy moves through states stored in the database, so a crashed pass continues where it stopped ([src/sources/live.js](src/sources/live.js)).
- **Polite fetching.** Pacing, backoff and a pause after a ban are shared by every collector ([src/sources/net.js](src/sources/net.js)).
- **LLM output is checked.** Quotes in an assessment are compared with the vacancy text. The LLM CLI runs in an empty temporary directory without the app's secrets, because vacancy text is untrusted input ([src/card/llm.js](src/card/llm.js)).
- **Duplicates fold into one card.** The same role posted on several sites is recognised as a twin ([src/vacancy/twin.js](src/vacancy/twin.js)).
- **Storage is split by the nature of the data.** Raw pages live in `raw.db`, everything derived from them in `app.db` ([ADR 0001](docs/adr/0001-split-storage-by-data-nature.md)).
- **One source per ATS platform, not per company** ([ADR 0002](docs/adr/0002-company-boards-source-per-ats-platform.md)).
- **Manual edits win.** The journal sets the application status in Notion, and a status changed by hand is final ([ADR 0004](docs/adr/0004-journal-sets-application-status-owner-edit-wins.md)).

## Layout

```text
bin/                 entry points
src/sources/         live pass, company boards, one driver per source, polite fetching
src/vacancy/         classifier, facts, twins, company info
src/card/            card text, LLM call, profile
src/chat/            bot, Telegram API, failure alerts
src/correspondence/  Gmail, Djinni inbox, journal
src/applications/    applications, stages, Notion
src/outreach/        recruiter search
src/storage/         schema of raw.db and app.db
history/             one-off history collector and analytics
deploy/              systemd units, backup, LLM CLI wrapper
prompts/             LLM prompts
test/                tests (node --test)
```

## Getting started

Node 22.13 or newer.

```bash
npm install
npm test
cp -n .env.example .env
cp -n profile.example.json profile.json
cp -n lists/boards.example.txt lists/boards.txt
cp -n lists/agencies.example.txt lists/agencies.txt
cp -n lists/no-outreach.example.txt lists/no-outreach.txt
SILENT=1 node --env-file=.env bin/live.js   # fill the database, no LLM calls, no cards
node --env-file=.env bin/live.js
```

Cards need `TELEGRAM_BOT_TOKEN`, `OWNER_CHAT_ID`, a CV in `cv/cv.json` (or `CV_FILE`), and an LLM command in `LLM_CMD`. Any CLI that reads a prompt from stdin and prints the answer will do. Notion, Gmail, the Djinni inbox and the search providers are optional. Every variable is explained in [.env.example](.env.example).

The first pass over a new source is silent: it stores vacancies and sends no cards.

## Documentation

The docs below, the prompts and the card interface are in Ukrainian.

- [CONTEXT.md](CONTEXT.md): domain glossary
- [docs/adr/](docs/adr/): architecture decisions
- [docs/deploy.md](docs/deploy.md): server setup
- [docs/history.md](docs/history.md): history collection and analytics
- [docs/segment.md](docs/segment.md): how vacancies are selected
- [docs/VACANCY_GUIDE.md](docs/VACANCY_GUIDE.md): how to read a vacancy
