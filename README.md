# Jobs scraper (Djinni, DOU)

Збирає вакансії з 01.01.2024 і виділяє Fullstack Node + React/Vue/Angular, middle–senior. Критерії відбору спільні, різниця між сайтами схована в драйверах `src/sources/drivers/<source>.js`. Джерело вибирається змінною `SOURCE` (`djinni` за замовчуванням), база за замовчуванням — `<source>.db`.

| Файл | Що робить | Де запускати |
|---|---|---|
| `history/fetch.js` | спільний цикл: пейсинг, бекоф, пише сирий HTML (gzip) у `<source>.db:raw`. Без залежностей | Proxmox |
| `history/parse.js` | `raw.db` → `app.db:jobs` (ключ (source, id)) + `fullstack.<source>.csv` + `fullstack.<source>.jsonl`. Спільні `classifier.js` і експорт | Мак, хвилини; можна переганяти скільки завгодно |
| `history/analyze.py` | `fullstack.<source>.jsonl` → `ANALYTICS.<source>.md`; кілька файлів → `ANALYTICS.combined.md` (злиття двійників між Джерелами) | Мак |
| `bin/report.js` | `app.db` → markdown-звіт по Дошках компаній (`node bin/report.js > BOARDS.md`) | Сервер |
| `src/sources/drivers/djinni.js` | перебір ID від 617000; парсинг сторінки Djinni | |
| `src/sources/drivers/dou.js` | discovery URL (Wayback CDX + sitemap); fetch з fallback на Wayback; парсинг сторінки DOU | |
| `bin/live.js` | живий прохід: RSS Djinni → fetch → `raw.db`/`app.db` → Картка в Telegram (`TELEGRAM_BOT_TOKEN`, `OWNER_CHAT_ID`). Стан у `app.db:live` | Сервер |
| `bin/bot.js` | довгоживучий бот (`djinni-bot.service`, `Restart=always`): long-poll `getUpdates`, лише `OWNER_CHAT_ID`. 🔁 під Карткою → нова Чернетка в тій самій Картці (`redrafts` в `app.db`, остання замінює попередню); ⏭ → пропуск без причини; реплай текстом на Картку → пропуск із цим текстом як причиною (`dismissals.reason`). Чат тримає лише те, що чекає рішення (`chat.js`): після ✅ / ⏭ / кнопок рекрутера повідомлення видаляються одразу, без дії — на 47-й годині (Telegram не дає видаляти старші за 48 год). Дані лишаються в `app.db` і Notion | Сервер |
| `src/applications/notion.js` | дашборд: наприкінці `live.js` односторонній пуш Карток у базу Notion (ADR 0003). Потрібні `NOTION_TOKEN` (інтеграція з доступом до бази) і `NOTION_DATA_SOURCE_ID`; без них пропускається. Колонки бази: Name (title), Employer, Salary, Dismiss reason, Draft (text), Source, Grade, Status (select), URL (url), Date (date). Status `Нова`/`Подано`/`Відхилено` ставить пуш, далі — вручну. Картка, що пішла з чату без рішення, стає `Відхилено` з причиною «без рішення» або `Подано`, якщо на неї вже є лист; змінене в Notion вручну не чіпається | Сервер |
| `src/sources/net.js` | пейсинг, бекоф, пауза при бані — спільні для `fetch.js` і `live.js` | |
| `src/sources/parse-helpers.js` | спільні хелпери парсингу (дати, зарплати, текст) | |
| `history/anchors.js` | одноразово: `src/sources/anchors.json` (ID → дата Djinni) зі знімків Wayback. Вже зібрано | Мак |

**Djinni:** ~65 год при 1 запит/с. У закритих вакансій на сторінці немає дати, тому `date_estimated` інтерполюється за ID з `anchors.json` (точність кілька днів). Для активних вакансій дата точна (`date_published`).

**DOU:** див. розділ «DOU» нижче.

## 1. Proxmox: LXC

Створи LXC: Debian 12, 1 vCPU, 512 MB RAM, 8 GB диска. Далі в консолі контейнера:

```bash
apt update && apt install -y curl ca-certificates sqlite3
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt install -y nodejs
mkdir -p /opt/djinni
```

Перевір, що IP не в бані (має вийти `<!DOCTYPE html>`, а не `Your IP address ... has been blocked`):

```bash
curl -s https://djinni.co/jobs/ | head -c 100
```

## 2. Залити і запустити

На Маці роздати файли (після скачування Ctrl+C):

```bash
python3 -m http.server 8765 --bind <host-ip>
```

У контейнері скачати:

```bash
cd /opt/djinni && mkdir -p history deploy src/sources/drivers && curl -f -o history/fetch.js http://<host-ip>:8765/history/fetch.js -o src/sources/parse-helpers.js http://<host-ip>:8765/src/sources/parse-helpers.js -o deploy/djinni-fetch.service http://<host-ip>:8765/deploy/djinni-fetch.service -o src/sources/drivers/djinni.js http://<host-ip>:8765/src/sources/drivers/djinni.js
```

У контейнері:

```bash
cp /opt/djinni/deploy/djinni-fetch.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now djinni-fetch
```

## 3. Стежити

```bash
journalctl -fu djinni-fetch
```

Раз на хвилину: `id 700123 | stored 83000 (+… ok, +… 404, 0 parked) | 0.98/s, limit 1.00/s | ETA ~41.2h`.
`PAUSE …` означає, що скрипт чекає після 429/5xx/бану/обриву мережі. Він продовжить сам, чіпати нічого не треба. `IP BANNED` перевіряється раз на 30 хв.

Скільки зібрано:

```bash
sqlite3 /opt/djinni/djinni.db "select status, count(*) from raw group by 1"
```

Швидкість змінюється в `Environment=RATE=…` у `/etc/systemd/system/djinni-fetch.service`, потім `systemctl daemon-reload && systemctl restart djinni-fetch`. Скрипт продовжить з місця зупинки.

Коли дійде до кінця (500 ID поспіль без вакансій), напише `done:` і зупиниться сам.

## 4. Забрати базу й розпарсити (Мак)

Вхідні з'єднання в контейнер закриті, тому контейнер сам шле файл на Мак.

1. На Маці (чекає на файл):

```bash
cd ~/PROJECTS/jobs-screpper && nc -l 8765 > djinni.db
```

2. У контейнері: безпечна копія (можна під час роботи), потім відправка на Мак:

```bash
cd /opt/djinni && sqlite3 djinni.db ".backup djinni-copy.db" && ls -lh djinni-copy.db && cat djinni-copy.db > /dev/tcp/<host-ip>/8765
```

3. На Маці, коли `nc` завершиться (розмір `djinni.db` має збігатися з `ls -lh` у контейнері):

```bash
ls -lh djinni.db && npm install && node history/parse.js
```

Результат: `fullstack.djinni.csv` (Excel/Sheets), `fullstack.djinni.jsonl`, таблиця `jobs` у `djinni.db` (всі вакансії, всі поля). Аналітика: `python3 history/analyze.py fullstack.djinni.jsonl > ANALYTICS.djinni.md`.

## Логіка відбору (`classifier.js` → `classify`)

- **stack_tier**
  - `high`: категорія Fullstack або «full-stack» в назві + Node-сигнал + фронт-сигнал;
  - `medium`: JS-категорія + обидва сигнали в назві або скілах; або Node у назві/скілах (назва не фронтенд) + будь-який фронт-фреймворк, навіть лише в описі;
  - `low`: сигнал тільки в описі, або «Fullstack (Laravel + React)», де Node лише в описі.
- **grade**: з назви (middle / senior / middle/senior; lead / architect / principal / staff / head / manager → `lead+`, junior). Без грейду в назві: з років досвіду (<2 junior, 2–4 middle, 5+ senior).
- **Експорт** (`in_export = 1`): tier high|medium, grade middle|middle/senior|senior, дата ≥ 2024-01-01.

Все інше лишається в `jobs`, тому фільтр змінюється SQL-запитом без повторного скрейпу.
Після зміни правил: `npm test` (`node --test`).

## DOU

Чим DOU відрізняється і що з цим робить `src/sources/drivers/dou.js`:

- **URL вакансії потребує слагу компанії** (`/companies/<slug>/vacancies/<id>/`, інакше 404), тому ID не перебираються. Перед fetch драйвер один раз збирає URL у таблицю `urls` у `dou.db`: Wayback CDX (усе, що архів бачив з 2024, ID ≥ 248000) + `sitemap-vacancies.xml` (активні). Прогрес зберігається (`meta.cdx_resume`), після рестарту discovery продовжує з місця зупинки.
- **Закриті вакансії лишаються на DOU**, тому сторінки качаються з живого сайту. Перейменований слаг дає 301, fetch іде за редиректом. Якщо live віддає 404, береться знімок Wayback (`from_archive = 1`).
- **Покриття історії ~30%** усіх вакансій DOU: Wayback зберігає не все. Для часток і зарплат вибірки достатньо, для абсолютних обсягів і порівняння кількості з Djinni — ні.
- **Дата на сторінці — це дата останнього оновлення** («підняття»), а не публікації. `date` = `date_estimated`: оцінка за ID. Якорі рахуються з самих даних як нижня огинаюча дат на сторінках (бакети по 500 ID), окремий `anchors.json` не потрібен.
- **Немає скілів і досвіду в роках.** Драйвер бере `skills` з блоку вимог в описі (від заголовка Requirements / Вимоги / Must have / Що для нас важливо … до Nice to have / Буде плюсом або наступного розділу), а `experience_years` — з «N+ years / N років» у цьому блоці. Якщо блок не знайдено, `requirements_found = 0`, і класифікація спирається лише на заголовок. Частку видно в кінці `parse.js`.
- **Категорії Fullstack на DOU немає.** Fullstack-вакансії публікують у `Node.js` або `Front End`, тож `high` дає тільки «full-stack» у заголовку.
- **Полів немає взагалі:** мови, тип компанії, домен, тестове, перегляди/відгуки. `analyze.py` пропускає ці метрики.

Запуск у тому ж LXC (код поруч з Djinni, у `/opt/djinni`). На Маці роздати файли, як у кроці 2, а в контейнері:

```bash
cd /opt/djinni && mkdir -p history deploy src/sources/drivers && curl -f -o history/fetch.js http://<host-ip>:8765/history/fetch.js -o src/sources/parse-helpers.js http://<host-ip>:8765/src/sources/parse-helpers.js -o deploy/dou-fetch.service http://<host-ip>:8765/deploy/dou-fetch.service -o src/sources/drivers/dou.js http://<host-ip>:8765/src/sources/drivers/dou.js
```

```bash
cp /opt/djinni/deploy/dou-fetch.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now dou-fetch
```

```bash
journalctl -fu dou-fetch
```

Спершу йдуть рядки `discovery: CDX page +… vacancy captures, … IDs total` (10–30 хв, CDX іноді віддає 504, тоді скрипт сам чекає), потім `discovery: sitemap …`, потім прогрес fetch, як у Djinni: `1234/34000 | stored …`. ~34k сторінок при 1 запит/с ≈ 10 год. Коли черга закінчиться, напише `done:` і зупиниться.

```bash
sqlite3 /opt/djinni/dou.db "select src, count(*) from urls group by 1; select status, count(*), sum(url like 'https://web.archive.org/%') from raw group by 1"
```

Забрати базу — як у кроці 4, але з `dou.db` (`.backup dou-copy.db`, на Маці `nc -l 8765 > dou.db`). Потім на Маці:

```bash
SOURCE=dou node history/parse.js && python3 history/analyze.py fullstack.dou.jsonl > ANALYTICS.dou.md
python3 history/analyze.py fullstack.djinni.jsonl fullstack.dou.jsonl > ANALYTICS.combined.md
```

## Сховище (ADR-0001)

`raw.db` — сирі сторінки всіх Джерел, ключ (source, id, revision). `app.db` — Вакансії (`jobs`). Одноразову міграцію зі старих баз виконано. `history/fetch.js` пише в `raw.db` (`DB=` змінює файл). Парс: `SOURCE=dou node history/parse.js`. Уся схема та її оновлення живуть у `src/storage/store.js` і застосовуються, коли процес відкриває базу.
