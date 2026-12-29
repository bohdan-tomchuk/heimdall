# Правила відбору в Сегмент

Код: [src/vacancy/classifier.js](../src/vacancy/classifier.js). Означення Сегмента є в [CONTEXT.md](../CONTEXT.md).

## Стек (`stack_tier`)

Сигнал Node: Node, Nest, Express, Fastify, Koa, Hapi, Adonis, tRPC. Сигнал фронтенду: React (крім React Native), Next.js, Vue, Nuxt, Angular.

- `high` і `medium` (fullstack) та `low` можливі, коли є обидва сигнали (в назві, скілах чи описі) і виконується хоча б одне: категорія JS або Fullstack, «full-stack» у назві, Node у назві.
  - `high`: категорія Fullstack або «full-stack» у назві.
  - `medium`: обидва сигнали в назві чи скілах, і назва не однобока; або Node в назві чи скілах, а назва не фронтендова (фронт тоді може бути лише в описі).
  - `low`: решта. Сюди ж падає Вакансія, де Node є тільки в описі, а в назві чи скілах названо інший бекенд: «Fullstack (Laravel + React)».
- `backend`: не fullstack, Node в назві чи скілах, назва бекендова й не фронтендова. Інший бекенд у назві чи скілах прибирає Вакансію, якщо Node немає в самій назві.
- `frontend`: назва фронтендова (не бекендова й не fullstack), у назві немає іншого бекенду, і є React, Next.js, Vue або Nuxt. Чистий Angular не входить.

## Грейд

Спершу з назви: `lead+` (lead, head, architect, principal, staff, CTO, manager, тімлід, техлід, керівник), `senior`, `middle/senior`, `middle`, `junior+` (Strong Junior, Junior+), `junior` (також trainee, intern). Якщо в назві грейду немає, то з років досвіду: менше 2 — `junior`, від 2 до 5 — `middle`, від 5 — `senior`, не вказано — `unknown`.

## Хто входить

- `inSegment` (Djinni, DOU): tier `high`, `medium`, `backend` або `frontend` і грейд `middle`, `middle/senior` чи `senior`. `junior+` входить лише з `high` та `medium`.
- `inBoardSegment` (усі інші Джерела): те саме плюс грейд `unknown`.
- `accessibleFromUkraine` (усі інші Джерела, для Картки та `in_export`): локація порожня; або названо Україну чи українське місто; або це широкий регіон (worldwide, Europe, EMEA, CET тощо) без вимоги офісу чи гібриду; або remote без прив'язки до іншої країни.

## Картка

У живому проході `in_export = 1` означає, що Вакансія пройшла правила вище. Картку не отримують закриті Вакансії, перший прохід нового Джерела чи Дошки компанії та Djinni-вакансії зі строгою вимогою досвіду, більшою за `experience_years` з Профілю. Двійник не створює нову Картку, а доповнює наявну.

В історичному зборі (`history/parse.js`) `in_export` — це `inSegment` і дата не раніше 2024-01-01 (`FROM_DATE`). Усі інші Вакансії теж лишаються в таблиці `jobs`, тому вибірку можна змінити SQL-запитом без повторного скачування. Після зміни правил запусти `npm test`.
