import { companyReport } from '../src/sources/report.js';
import { readConfig } from '../src/config.js';
import { openApp } from '../src/storage/store.js';

process.stdout.write(companyReport(openApp(readConfig().appDb, { readOnly: true })));
