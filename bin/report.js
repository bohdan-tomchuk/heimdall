import { DatabaseSync } from 'node:sqlite';
import { companyReport } from '../src/sources/report.js';

process.stdout.write(companyReport(new DatabaseSync(process.env.APP_DB ?? 'app.db', { readOnly: true })));
