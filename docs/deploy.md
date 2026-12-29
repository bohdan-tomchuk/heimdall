# Сервер

Debian (LXC або VM), Node 24, sqlite3. Код лежить у `/opt/djinni`, юніти запускають `/usr/bin/node`. Префікс `djinni-` в назвах юнітів і шляхах історичний: вони обслуговують усі Джерела.

```bash
apt update && apt install -y curl ca-certificates sqlite3
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt install -y nodejs
mkdir -p /opt/djinni
```

## Код і налаштування

На сервері немає git. Відстежувані файли пакуються локально:

```bash
git archive HEAD | ssh root@<server> 'tar x -C /opt/djinni'
```

На сервері: `cd /opt/djinni && npm install --omit=dev`.

Те, чого немає в git, копіюється руками: CV (`cv/cv.json`), `profile.json`, `lists/boards.txt`, `lists/agencies.txt`, `lists/no-outreach.txt`.

Налаштування лежать у `/opt/djinni/bot.env`. Це `EnvironmentFile` для юнітів bot, live, mail та outreach, змінні ті самі, що в [.env.example](../.env.example). Значення з пробілами й одинарними лапками бери в подвійні лапки.

## Юніти

| Юніт у `deploy/` | Що запускає | Розклад |
|---|---|---|
| `djinni-bot.service` | `bin/bot.js` | постійно, `Restart=always` |
| `djinni-live.service` + `.timer` | `bin/live.js`, таймаут 10 хв | за київським часом: кожні 15 хв з 08:00 до 21:45, о 22:00, 23:00 і щогодини з 00:00 до 07:00 |
| `djinni-mail.service` + `.timer` | `bin/mail.js`, таймаут 10 хв | кожні 20 хв |
| `djinni-outreach.service` + `.timer` | `bin/outreach.js`, таймаут 30 хв | понеділок–п'ятниця, 09:00 за Києвом |
| `djinni-backup.service` + `.timer` | `deploy/backup.sh` | щодня о 03:30 за Києвом |
| `djinni-fetch.service`, `dou-fetch.service` | `history/fetch.js` | вручну, див. [history.md](history.md) |

```bash
cp /opt/djinni/deploy/*.service /opt/djinni/deploy/*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now djinni-bot.service djinni-live.timer djinni-mail.timer djinni-outreach.timer djinni-backup.timer
```

Логи:

```bash
journalctl -fu djinni-live
journalctl -fu djinni-bot
systemctl list-timers
```

## Оновлення

```bash
git archive HEAD | ssh root@<server> 'tar x -C /opt/djinni'
```

Далі на сервері: скопіюй змінені юніти в `/etc/systemd/system/`, `systemctl daemon-reload`, `systemctl restart djinni-bot` (бот читає промпти при старті). Якщо змінилися залежності, повтори `npm install --omit=dev`.

`tar` не видаляє файли, яких уже немає в репозиторії. Прибирай їх руками.

Схема бази оновлюється сама, коли процес її відкриває.

## Перший прохід нового Джерела

Великий перший прохід може не вкластися в `TimeoutStartSec` юніта `djinni-live.service`. Тоді запусти його один раз руками з зупиненим таймером:

```bash
systemctl stop djinni-live.timer
systemd-run --unit=djinni-first-pass --working-directory=/opt/djinni -p EnvironmentFile=/opt/djinni/bot.env /usr/bin/node bin/live.js
journalctl -fu djinni-first-pass
```

Коли прохід закінчиться: `systemctl start djinni-live.timer`.

## LLM CLI

`deploy/llm-run` — це `LLM_CMD` для сервера. Він запускає `agy` (`/home/llm/.local/bin/agy`) від окремого користувача `llm` і пробує моделі з `LLM_MODELS` по черзі (роздільник `|`). Наступна модель береться лише тоді, коли в попередньої вичерпана квота. Така модель пропускається наступні 15 хв.

```bash
useradd -m llm
install -m 755 /opt/djinni/deploy/llm-run /usr/local/bin/llm-run
```

`agy` встановлюється й авторизується під користувачем `llm`. Заборони інструменти CLI в `~llm/.gemini/antigravity-cli/settings.json`: текст Вакансії є недовіреним вводом. У `bot.env` вкажи `LLM_CMD=/usr/local/bin/llm-run`. Окремі команди для окремих задач описані в `.env.example`.

## Notion

Потрібні `NOTION_TOKEN` (інтеграція з доступом до баз) та id джерел даних.

| Змінна | База та її властивості |
|---|---|
| `NOTION_DATA_SOURCE_ID` | Картки: Name (title), Employer, Salary, Dismiss reason, Draft, Auto status (text), Source, Grade, Status (select), URL (url), Date (date) |
| `NOTION_MESSAGES_DS_ID` | «Листування»: Name (title), Date (date), Direction, Channel, Event, Confidence (select), Counterpart, Text (text), Link (url), Картка (relation на Картки) |
| `NOTION_OUTREACH_DS_ID` | рекрутери: Name (title), Company, Role, Note, Message, Others (text), Profile, Vacancy (url), Status (select), Vacancy date, Invited, Messaged (date) |

## Бекап

`deploy/backup.sh` щоночі робить копії `raw.db` та `app.db` через `sqlite3 .backup`, стискає їх і відправляє через rclone. Один раз постав rclone і налаштуй remote (`apt install -y rclone`, `rclone config`). Remote за замовчуванням `gdrive:djinni-backup`. Інший задається `RCLONE_REMOTE` через `systemctl edit djinni-backup.service` (`bot.env` цей юніт не читає).

Локально в `/var/backups/djinni` лишаються тільки сьогоднішня копія та попередня. За приміткою в скрипті, день займає близько 2.5 ГБ, диск 20 ГБ, а під час бекапу треба близько 3.6 ГБ вільного місця.
