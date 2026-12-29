import { companyReport } from '../src/sources/report.js';
import { readConfig } from '../src/config.js';
import { openDb } from '../src/runtime.js';

process.stdout.write(companyReport(openDb(readConfig().appDb, { readOnly: true })));
