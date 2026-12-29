# Історичний збір (Djinni, DOU)

Разовий збір Вакансій з 2024 року для аналітики ринку. Живий режим від нього не залежить. Правила відбору описані в [segment.md](segment.md).

| Файл | Що робить | Де запускати |
|---|---|---|
| `history/fetch.js` | скачує сторінки Джерела й пише сирий HTML (gzip) у `raw` | сервер |
| `history/parse.js` | `raw.db` → `app.db` (таблиця `jobs`), `fullstack.<source>.csv`, `fullstack.<source>.jsonl` | локально, хвилини |
| `history/analyze.py` | `fullstack.<source>.jsonl` → аналітика в stdout | локально |
| `history/anchors.js` | `src/sources/anchors.json` (ID → дата Djinni) зі знімків Wayback. Файл уже в репозиторії | локально, разово |

Джерело задає `SOURCE`: `djinni` (за замовчуванням) або `dou`. Пейсинг і бекоф спільні з живим режимом: [src/sources/net.js](../src/sources/net.js).

## Скачування на сервері

Код доставляється так само, як у [deploy.md](deploy.md). Обидва юніти, `deploy/djinni-fetch.service` і `deploy/dou-fetch.service`, пишуть у `raw.db`.

Перевір, що IP сервера не в бані Djinni (має вийти `<!DOCTYPE html>`, а не `Your IP address ... has been blocked`):

```bash
curl -s https://djinni.co/jobs/ | head -c 100
```

```bash
cp /opt/djinni/deploy/djinni-fetch.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now djinni-fetch
```

Для DOU те саме з `dou-fetch`.

Пейсер у кожного процесу свій. Якщо на сервері працює живий режим, сайт отримує запити від обох.

Djinni: перебір ID від 617000, близько 65 год при 1 запит/с. Коли 500 ID поспіль не дають вакансій, скрипт пише `done:` і зупиняється. У закритих вакансій на сторінці немає дати, тому `date_estimated` інтерполюється за ID з `anchors.json` (точність кілька днів). Для активних вакансій дата точна (`date_published`).

## Стежити

```bash
journalctl -fu djinni-fetch
```

Раз на хвилину: `id 700123 | stored 83000 (+… ok, +… 404, 0 parked this run) | 0.98/s, limit 1.00/s | ETA ~41.2h`.
`PAUSE …` означає, що скрипт чекає після 429/5xx/бану/обриву мережі. Він продовжить сам, чіпати нічого не треба. `IP BANNED` перевіряється раз на 30 хв. Після рестарту вже збережені сторінки не скачуються вдруге.

Швидкість задає `RATE` (запитів за секунду). Щоб змінити, постав інше значення в `/etc/systemd/system/djinni-fetch.service`, потім `systemctl daemon-reload && systemctl restart djinni-fetch`.

Скільки зібрано:

```bash
sqlite3 /opt/djinni/raw.db "select source, status, count(*) from raw group by 1, 2"
```

Для DOU:

```bash
sqlite3 /opt/djinni/raw.db "select src, count(*) from urls group by 1; select status, count(*), sum(url like 'https://web.archive.org/%') from raw where source = 'dou' group by 1"
```

## Забрати базу й розпарсити

`parse.js` перебудовує рядки свого Джерела в `jobs` з нуля й тримає одну транзакцію запису на `app.db`. Не запускай його на базі, з якою працюють живі процеси. Нижче він пише в окрему `history.db`.

На сервері зроби копію (можна під час роботи):

```bash
cd /opt/djinni && sqlite3 raw.db ".backup raw-copy.db" && ls -lh raw-copy.db
```

Локально, в корені репозиторію (розмір файлу має збігатися):

```bash
ssh root@<server> 'cat /opt/djinni/raw-copy.db' > raw-server.db
npm install
RAW_DB=raw-server.db APP_DB=history.db node history/parse.js
SOURCE=dou RAW_DB=raw-server.db APP_DB=history.db node history/parse.js
python3 history/analyze.py fullstack.djinni.jsonl > ANALYTICS.djinni.md
python3 history/analyze.py fullstack.dou.jsonl > ANALYTICS.dou.md
python3 history/analyze.py fullstack.djinni.jsonl fullstack.dou.jsonl > ANALYTICS.combined.md
```

`parse.js` можна переганяти скільки завгодно. `fullstack.<source>.csv` відкривається в Excel чи Sheets. Кілька файлів для `analyze.py` дають спільний звіт, де Двійники між Джерелами злиті.

## DOU

Чим DOU відрізняється і що з цим робить `src/sources/drivers/dou.js`:

- **URL вакансії потребує слагу компанії** (`/companies/<slug>/vacancies/<id>/`, інакше 404), тому ID не перебираються. Перед fetch драйвер один раз збирає URL у таблицю `urls` тієї ж бази, куди пише fetch: Wayback CDX (усе, що архів бачив з 2024, ID ≥ 248000) + `sitemap-vacancies.xml` (активні). Прогрес зберігається (`meta.cdx_resume`), після рестарту discovery продовжує з місця зупинки.
- **Закриті вакансії лишаються на DOU**, тому сторінки качаються з живого сайту. Перейменований слаг дає 301, fetch іде за редиректом. Якщо live віддає 404, береться знімок Wayback (`from_archive = 1`).
- **Покриття історії ~30%** усіх вакансій DOU: Wayback зберігає не все. Для часток і зарплат вибірки достатньо, для абсолютних обсягів і порівняння кількості з Djinni — ні.
- **Дата на сторінці — це дата останнього оновлення** («підняття»), а не публікації. `date` = `date_estimated`: оцінка за ID. Якорі рахуються з самих даних як нижня огинаюча дат на сторінках (бакети по 500 ID), окремий `anchors.json` не потрібен.
- **Немає скілів і досвіду в роках.** Драйвер бере `skills` з блоку вимог в описі (від заголовка Requirements / Вимоги / Must have / Що для нас важливо … до Nice to have / Буде плюсом або наступного розділу), а `experience_years` — з «N+ years / N років» у цьому блоці. Якщо блок не знайдено, `requirements_found = 0`, `skills` порожні, і класифікація спирається на заголовок та опис. Частку видно в кінці `parse.js`.
- **Категорії Fullstack на DOU немає.** Fullstack-вакансії публікують у `Node.js` або `Front End`, тож `high` дає тільки «full-stack» у заголовку.
- **Полів немає взагалі:** мови, тип компанії, домен, тестове, перегляди/відгуки. `analyze.py` пропускає ці метрики.

У логу спершу йдуть рядки `discovery: CDX page +… vacancy captures, … IDs total` (10–30 хв, CDX іноді віддає 504, тоді скрипт сам чекає), потім `discovery: sitemap …`, потім прогрес fetch, як у Djinni: `1234/34000 | stored …`. ~34k сторінок при 1 запит/с ≈ 10 год. Коли черга закінчиться, напише `done:` і зупиниться.
