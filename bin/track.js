// node bin/track.js <source>:<id> [--apply]   e.g. node bin/track.js ashby:775094bc-d735-4d6f-bc21-3d2e7b1f2ff5 --apply
// For a Vacancy the Owner found or applied to by hand that never got a Card (a new board's first pass is silent,
// the Source link is dead, ...): the next live pass sends its Card, same path as boards.js:130 uses for a reopened posting.
// --apply also records the Application now (stage «подано»); the Card then shows ✅ Подано ✔. Without it, press ✅ on the Card.
import { DatabaseSync } from 'node:sqlite';
import { apply } from '../src/applications/applications.js';

const [spec, flag] = process.argv.slice(2);
const i = spec?.indexOf(':') ?? -1;
if (i < 1) { console.error('usage: node bin/track.js <source>:<id> [--apply]'); process.exit(1); }
const source = spec.slice(0, i);
const id = /^\d+$/.test(spec.slice(i + 1)) ? +spec.slice(i + 1) : spec.slice(i + 1);

const app = new DatabaseSync(process.env.APP_DB ?? 'app.db');
app.exec('PRAGMA busy_timeout = 10000');
const job = app.prepare('SELECT title, company, in_export, is_active FROM jobs WHERE source = ? AND id = ?').get(source, id);
if (!job) { console.error(`no such Vacancy ${source}:${id} (the board pass must have stored it first)`); process.exit(1); }
if (!job.in_export || !job.is_active) { console.error('the pass sends no Card for a Vacancy outside the Segment or closed'); process.exit(1); }
const hasCard = app.prepare('SELECT 1 FROM cards WHERE source = ? AND id = ? AND message_id > 0').get(source, id);
if (!hasCard) {
  app.prepare("UPDATE live SET state = 'fetched', silent = 0 WHERE source = ? AND id = ?").run(source, id);
}
if (flag === '--apply') console.log(apply(app, { source, id }) ? 'Application created' : 'Application already existed');
console.log(`${job.company} · ${job.title}: ${hasCard ? 'already has a Card' : 'Card goes out on the next live pass'}`);
